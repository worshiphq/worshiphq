import "server-only";
import { LIVE_CHURCH } from "@/lib/live-church";
import { db } from "@/lib/db";
import { onlyWithFeature } from "@/lib/plan-gate-batch";
import { notifyChurchAdmins } from "@/lib/notify/admins";
import { localParts, mmddInTz, ymdInTz, timeReached } from "@/lib/time/tz";
import { templateFor, renderTemplate } from "@/lib/messages/registry";
import { forEachChurch, type Deadline } from "@/lib/automations/pool";
import { escapeHtml } from "@/lib/html";

/**
 * Birthday automations. The cron runs hourly; for each church we only act when
 * the church's LOCAL hour equals its birthdaySendHour, so messages land in the
 * morning wherever the church is.
 *
 *  - Member wish     (birthdayWishOn):     text each member on their birthday.
 *  - Admin same-day  (birthdayAdminAlertOn): tell admins who's celebrating today.
 *  - Weekly digest   (birthdayDigestOn):    on birthdayDigestDay, list the week.
 */
export async function runBirthdays(now = new Date(), ignoreHour = false, deadline?: Deadline) {
  const churches = await onlyWithFeature(await db.church.findMany({
    where: {
      ...LIVE_CHURCH,
      OR: [{ birthdayWishOn: true }, { anniversaryWishOn: true }, { birthdayAdminAlertOn: true }, { birthdayDigestOn: true }],
    },
    select: {
      id: true, name: true, timezone: true, birthdaySendHour: true, birthdayLastSent: true,
      birthdayWishOn: true, anniversaryWishOn: true, birthdayAdminAlertOn: true, birthdayDigestOn: true, birthdayDigestDay: true,
      messageTemplates: true,
    },
  }), "sms"); // Member wishes need SMS: Starter and up, or a Free church inside its free Communications trial.
  // Today's-birthdays alerts and the weekly list to admins are Starter and up only (not part of the SMS trial).
  const adminExtras = new Set((await onlyWithFeature(churches, "birthday-automations")).map((c) => c.id));

  let wishes = 0, anniversaries = 0, adminAlerts = 0, digests = 0;

  const pool = await forEachChurch(churches, async (church) => {
    const { weekday } = localParts(now, church.timezone);
    // Fire once the church's local clock reaches its send time (a precise trigger
    // may run many times an hour). On the daily cron (ignoreHour) always try.
    if (!ignoreHour && !timeReached(now, church.timezone, church.birthdaySendHour, 0)) return;

    // Claim today atomically so the birthday batch runs ONCE per day no matter
    // how often the cron ticks - this is what stops the repeated texts.
    const todayYmd = ymdInTz(now, church.timezone);
    const claim = await db.church.updateMany({
      // `NOT: { col: x }` matches NOTHING when col is NULL, so a church that had never
      // run yet could never claim a day. Spell out the NULL case.
      where: { id: church.id, OR: [{ birthdayLastSent: null }, { birthdayLastSent: { not: todayYmd } }] },
      data: { birthdayLastSent: todayYmd },
    });
    if (claim.count === 0) return; // already ran today

    const todayKey = mmddInTz(now, church.timezone, 0);

    // Members celebrating today.
    // People locked by the plan's member limit get no wishes and are left out of admin lists.
    const { notLockedWhere } = await import("@/lib/member-lock");
    const notLocked = await notLockedWhere(church.id);
    const todayPeople = await db.person.findMany({
      where: { churchId: church.id, status: { not: "inactive" }, birthday: todayKey, ...notLocked },
      select: { firstName: true, lastName: true, title: true, phone: true },
    });

    // 1) Wish each member (SMS).
    if (church.birthdayWishOn && todayPeople.length > 0) {
      const tpl = templateFor(church.messageTemplates, "birthday_wish");
      const { sendChurchSms } = await import("@/lib/sms/credits");
      for (const p of todayPeople) {
        if (!p.phone) continue;
        const text = renderTemplate(tpl, { title: p.title ?? "", name: p.firstName, church: church.name });
        try { const r = await sendChurchSms(church.id, p.phone, text, { note: "Birthday wish" }); if (r.ok) wishes++; }
        catch { /* keep going */ }
      }
    }

    // 1b) Wedding anniversaries: text each partner on the day (built in and on by default, like birthday wishes).
    if (church.anniversaryWishOn) {
      const couples = await db.person.findMany({
        where: { churchId: church.id, status: { not: "inactive" }, anniversary: todayKey, phone: { not: null }, ...notLocked },
        select: { firstName: true, title: true, phone: true },
      });
      if (couples.length > 0) {
        const tpl = templateFor(church.messageTemplates, "anniversary_wish");
        const { sendChurchSms } = await import("@/lib/sms/credits");
        for (const p of couples) {
          const text = renderTemplate(tpl, { title: p.title ?? "", name: p.firstName, church: church.name });
          try { const r = await sendChurchSms(church.id, p.phone!, text, { note: "Anniversary wish" }); if (r.ok) anniversaries++; }
          catch { /* keep going */ }
        }
      }
    }

    // 2) Same-day admin alert.
    if (church.birthdayAdminAlertOn && adminExtras.has(church.id) && todayPeople.length > 0) {
      const names = todayPeople.map((p) => `${p.firstName} ${p.lastName}`.trim());
      const sms = renderTemplate(templateFor(church.messageTemplates, "birthday_admin_today"), {
        count: String(todayPeople.length), church: church.name, list: names.slice(0, 8).join(", ") + (names.length > 8 ? "..." : ""),
      });
      await notifyChurchAdmins(church.id, {
        subject: "Today's birthdays",
        push: { kind: "reports", title: "Birthdays today", body: names.slice(0, 5).join(", ") + (names.length > 5 ? ` and ${names.length - 5} more` : ""), url: "/app/birthdays" },
        // The church chose this in its birthday settings, so it goes even if form-submission alerts are off.
        force: true,
        sms,
        emailHtml: `<h2>Birthdays today - ${escapeHtml(church.name)}</h2><ul>${names.map((n) => `<li>${escapeHtml(n)}</li>`).join("")}</ul>`,
      });
      adminAlerts++;
    }

    // 3) Weekly digest on the chosen weekday.
    if (church.birthdayDigestOn && adminExtras.has(church.id) && weekday === church.birthdayDigestDay) {
      const keys: string[] = [];
      const labelByKey = new Map<string, string>();
      for (let i = 0; i < 7; i++) {
        const key = mmddInTz(now, church.timezone, i);
        keys.push(key);
        const d = new Date(now.getTime() + i * 86400000);
        labelByKey.set(key, d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" }));
      }
      const people = await db.person.findMany({
        where: { churchId: church.id, status: { not: "inactive" }, birthday: { in: keys }, ...notLocked },
        select: { firstName: true, lastName: true, birthday: true },
      });
      if (people.length > 0) {
        people.sort((a, b) => keys.indexOf(a.birthday!) - keys.indexOf(b.birthday!));
        const smsList = people.slice(0, 8).map((p) => `${p.firstName} ${p.lastName} (${labelByKey.get(p.birthday!)?.split(",")[0] ?? ""})`).join(", ");
        const sms = renderTemplate(templateFor(church.messageTemplates, "birthday_digest"), {
          count: String(people.length), church: church.name, list: `${smsList}${people.length > 8 ? "..." : ""}`,
        });
        await notifyChurchAdmins(church.id, {
          subject: "This week's birthdays",
          push: { kind: "reports", title: "Birthdays this week", body: smsList, url: "/app/birthdays" },
          force: true,
          sms,
          emailHtml: `<h2>Birthdays this week - ${escapeHtml(church.name)}</h2><ul>${people.map((p) => `<li>${escapeHtml(`${p.firstName} ${p.lastName}`)} - ${escapeHtml(labelByKey.get(p.birthday!) ?? "")}</li>`).join("")}</ul>`,
        });
        digests++;
      }
    }
  }, { deadline, label: "birthdays" });

  return { churches: churches.length, wishes, anniversaries, adminAlerts, digests, ...pool };
}
