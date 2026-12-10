import "server-only";
import { LIVE_CHURCH } from "@/lib/live-church";
import { db } from "@/lib/db";
import { onlyWithFeature } from "@/lib/plan-gate-batch";
import type { Prisma } from "@prisma/client";
import { localParts, ymdInTz, timeReached } from "@/lib/time/tz";
import { DAYS_FULL, remindersFor, parseSchedule, effectiveRemind, type ScheduleEntry } from "@/lib/groups/meeting-reminder";
import { sendChurchSms } from "@/lib/sms/credits";
import { forEachChurch, type Deadline } from "@/lib/automations/pool";

/**
 * Auto meeting reminders. Every meeting day can carry its own timing (e.g. the
 * Sunday meeting is reminded the day before, the Wednesday one that morning);
 * a day without its own timing follows the group's default. Runs hourly; each
 * meeting is reminded once, guarded so it never doubles up.
 *
 *  - Days with their own timing: guarded per day by the meeting DATE that was
 *    reminded (meetingReminderSent), so each meeting is texted exactly once.
 *  - Days on the group default: unchanged from before, guarded once a day by
 *    meetingReminderLastSent.
 * Groups set to manual are skipped here (they use the "Send now" button).
 */
export async function runGroupMeetingReminders(now = new Date(), ignoreHour = false, deadline?: Deadline) {
  const churches = await onlyWithFeature(await db.church.findMany({
    where: { ...LIVE_CHURCH, groups: { some: { meetingReminderOn: true, meetingReminderAuto: true } } },
    select: { id: true, name: true, timezone: true },
  }), "sms");

  let sent = 0;
  const pool = await forEachChurch(churches, async (church) => {
    const { weekday: todayWeekday } = localParts(now, church.timezone);
    const todayYmd = ymdInTz(now, church.timezone);

    // People locked by the plan's member limit get no reminders.
    const { notLockedWhere } = await import("@/lib/member-lock");
    const notLocked = await notLockedWhere(church.id);
    const groups = await db.group.findMany({
      where: { churchId: church.id, meetingReminderOn: true, meetingReminderAuto: true },
      select: {
        id: true, name: true, meetingSchedule: true, meetingDays: true, meetingDay: true, meetingTime: true,
        meetingReminderText: true, meetingReminderLeadDays: true, meetingReminderHour: true, meetingReminderMinute: true, meetingReminderWeekday: true,
        meetingReminderLastSent: true, meetingReminderSent: true,
        members: { where: { phone: { not: null }, ...notLocked }, select: { phone: true } },
      },
    });

    for (const g of groups) {
      let schedule = parseSchedule(g.meetingSchedule);
      if (schedule.length === 0 && g.meetingDay) schedule = [{ day: g.meetingDay, time: g.meetingTime }];
      if (schedule.length === 0) continue;

      const defaults = { leadDays: g.meetingReminderLeadDays, hour: g.meetingReminderHour, minute: g.meetingReminderMinute, weekday: g.meetingReminderWeekday };
      const sentMap = (g.meetingReminderSent && typeof g.meetingReminderSent === "object" && !Array.isArray(g.meetingReminderSent)
        ? { ...(g.meetingReminderSent as Record<string, string>) } : {}) as Record<string, string>;

      // Work out which meetings are due right now.
      const due: ScheduleEntry[] = [];
      const dueOwn: { day: string; meetingYmd: string }[] = [];
      let dueDefault = false;
      for (const entry of schedule) {
        const r = effectiveRemind(entry, defaults);
        if (r.kind === "off") continue;
        if (!ignoreHour && !timeReached(now, church.timezone, r.hour, r.minute)) continue;

        if (r.kind === "weekday") {
          // Group default, absolute weekday: remind about ALL default-timed meetings that day.
          if (todayWeekday !== r.weekday || g.meetingReminderLastSent === todayYmd) continue;
          due.push(entry);
          dueDefault = true;
          continue;
        }
        const target = new Date(now.getTime() + r.leadDays * 86400000);
        if (DAYS_FULL[localParts(target, church.timezone).weekday] !== entry.day) continue;
        const meetingYmd = ymdInTz(now, church.timezone, r.leadDays);
        if (r.custom) {
          if (sentMap[entry.day] === meetingYmd) continue; // this meeting was already reminded
          due.push(entry);
          dueOwn.push({ day: entry.day, meetingYmd });
        } else {
          if (g.meetingReminderLastSent === todayYmd) continue;
          due.push(entry);
          dueDefault = true;
        }
      }
      if (due.length === 0) continue;

      const phones = g.members.map((m) => m.phone!).filter(Boolean);
      if (phones.length === 0) continue;

      // One text per message: a day with its own message gets its own text; the rest share the group's message.
      const texts = remindersFor(due, g.meetingReminderText, { church: church.name, group: g.name });
      const okDays = new Set<string>();
      let outOfCredit = false;
      for (const t of texts) {
        const res = await sendChurchSms(church.id, phones, t.text, { note: `Meeting reminder: ${g.name}` });
        if (!res.ok) { if (res.insufficient) { outOfCredit = true; break; } continue; } // don't mark sent on failure
        t.days.forEach((d) => okDays.add(d));
        sent += res.sent;
      }

      // Mark only what was really sent.
      const ownSent = dueOwn.filter((d) => okDays.has(d.day));
      const defaultSent = dueDefault && due.some((e) => okDays.has(e.day) && !dueOwn.some((o) => o.day === e.day));
      for (const d of ownSent) sentMap[d.day] = d.meetingYmd;
      if (defaultSent || ownSent.length) {
        await db.group.update({
          where: { id: g.id },
          data: {
            ...(defaultSent ? { meetingReminderLastSent: todayYmd } : {}),
            ...(ownSent.length ? { meetingReminderSent: sentMap as unknown as Prisma.InputJsonValue } : {}),
          },
        });
      }
      if (outOfCredit) break;
    }
  }, { deadline, label: "groupMeetings" });

  return { churches: churches.length, sent, ...pool };
}
