/**
 * Christmas renewal extension (14 Dec 2026).
 *   DRY:   npx tsx --require ./scripts/qa/preload-session.cjs --env-file=.env scripts/xmas-renewal-extension.ts
 *   APPLY: ... scripts/xmas-renewal-extension.ts --apply
 *
 * 1. Every paid church whose renewal date falls before 20 Dec (due soon, or expired and in grace) gets its
 *    renewal date moved to 25 Dec, so it renews inside the Christmas sale (40% off monthly, 20 Dec - 4 Jan).
 * 2. Every church that already dropped to Free in December (a "lapsed" billing event) is put back on the plan
 *    it last paid for, with the same 25 Dec renewal date.
 * 3. Each gets a personal 40%-off monthly coupon (locked to the church, single use, until 4 Jan) so it can pay the
 *    Christmas price before the public sale opens, and its Main Admin gets one email with the code.
 * 4. The public Christmas sale is switched on (its window still starts 20 Dec).
 *
 * The normal 7 days of grace after the renewal date still apply. The "7 days left" reminder is marked as sent
 * so no reminder lands before the sale starts; the 3-day and 1-day reminders (22 and 24 Dec) still go out.
 * A re-run skips any church already emailed (outreach template below).
 */
import { db } from "@/lib/db";
import { LIVE_CHURCH } from "@/lib/live-church";
import { sendOutreach } from "@/lib/outreach/send";
import { logBillingEvent } from "@/lib/billing/events";

const APPLY = process.argv.includes("--apply");
const TEMPLATE = "xmas-renewal-extension";
const CUTOFF = new Date("2026-12-20T00:00:00Z");
const NEW_RENEWAL = new Date("2026-12-25T23:59:00Z");
const LAPSED_SINCE = new Date("2026-12-01T00:00:00Z");

const COUPON_NOTE = "Christmas early access (xmas-renewal-extension)";
const COUPON_EXPIRES = new Date("2027-01-04T23:59:00Z");
const ALPHA = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const newCode = () => "XMAS40-" + Array.from({ length: 5 }, () => ALPHA[Math.floor(Math.random() * ALPHA.length)]).join("");

/** One 40%-off monthly code per church, locked to it, single use, until 4 Jan. Re-uses one made on an earlier run. */
async function couponFor(churchId: string): Promise<string> {
  const have = await db.coupon.findFirst({ where: { churchId, note: COUPON_NOTE }, select: { code: true } });
  if (have) return have.code;
  if (!APPLY) return "XMAS40-?????";
  for (;;) {
    const code = newCode();
    if (await db.coupon.findFirst({ where: { code: { equals: code, mode: "insensitive" } } })) continue;
    await db.coupon.create({ data: { code, discountType: "percent", discountValue: 40, interval: "monthly", churchId, note: COUPON_NOTE, expiresAt: COUPON_EXPIRES } });
    return code;
  }
}

const PLAN_NAME: Record<string, string> = { starter: "Starter", pro: "Pro", max: "Max" };

const SUBJECT = "Merry Christmas: we've extended your WorshipHQ renewal to 25 December";
const body = (plan: string, wasLapsed: boolean, code: string) => `Hello {{name}},

Merry Christmas from all of us at WorshipHQ!

${wasLapsed
  ? `Your church recently moved to the Free plan when your ${plan} renewal passed. As part of our Christmas promo, we've put you back on ${plan}, with everything you had before, and moved your renewal date to 25 December.`
  : `Your ${plan} plan was due for renewal this month. As part of our Christmas promo, we've moved your renewal date to 25 December, so you keep everything you have now and you don't need to pay anything today.`}

Even better, you don't have to wait for the Christmas sale. Your church has its own early-access code that gives you 40% off before the sale opens:

Your code: ${code}

Renewing opens on 18 December (a week before your renewal date), and you can upgrade to a bigger plan any time from today. Enter the code when you pay for a monthly plan. It works only for your church, once, until 4 January. Here are the Christmas prices:

- Starter: GHS 72 (was GHS 120)
- Pro: GHS 210 (was GHS 350)
- Max: GHS 318 (was GHS 530)

From 20 December the 40% sale also opens to everyone, so between now and 4 January you can renew ${plan} or move to another plan at these prices.

Please renew by 26 December. If the renewal isn't paid, your church moves to the Free plan, and nothing you've saved is lost. Even then, the Christmas price is still yours: upgrade any time before 4 January and you pay 40% less.

To renew, open WorshipHQ, go to Settings, then Billing.

Need help? Just reply to this email.

God Bless You!`;

const real = (e: string | null | undefined): e is string => !!e && !e.endsWith("@invite.worshiphq.app");

async function mainAdmin(churchId: string) {
  return (await db.user.findFirst({ where: { churchId, role: "Owner" }, orderBy: { createdAt: "asc" }, select: { id: true, name: true, email: true } }))
    ?? (await db.user.findFirst({ where: { churchId, role: "Admin" }, orderBy: { createdAt: "asc" }, select: { id: true, name: true, email: true } }));
}

type Row = { churchId: string; name: string; plan: string; lapsed: boolean; was: string };

async function main() {
  console.log(APPLY ? "APPLYING\n" : "DRY RUN (nothing written, nothing sent)\n");
  const rows: Row[] = [];

  const due = await db.subscription.findMany({
    where: { status: { not: "grace" }, plan: { not: "free" }, renewsAt: { lt: CUTOFF }, church: LIVE_CHURCH },
    select: { churchId: true, plan: true, status: true, renewsAt: true, church: { select: { name: true } } },
  });
  for (const s of due) rows.push({ churchId: s.churchId, name: s.church.name, plan: s.plan, lapsed: false, was: `${s.status}, renews ${s.renewsAt!.toISOString().slice(0, 10)}` });

  const ev = await db.billingEvent.findMany({ where: { kind: "lapsed", createdAt: { gte: LAPSED_SINCE }, church: LIVE_CHURCH }, select: { churchId: true } });
  const freeNow = await db.subscription.findMany({ where: { plan: "free", churchId: { in: [...new Set(ev.map((e) => e.churchId))] } }, select: { churchId: true, church: { select: { name: true } } } });
  for (const f of freeNow) {
    const pay = await db.planPayment.findFirst({ where: { churchId: f.churchId, plan: { in: Object.keys(PLAN_NAME) } }, orderBy: { createdAt: "desc" }, select: { plan: true } });
    if (!pay) { console.log(`  SKIP ${f.church.name}: lapsed but no plan payment on record`); continue; }
    rows.push({ churchId: f.churchId, name: f.church.name, plan: pay.plan, lapsed: true, was: "free (lapsed)" });
  }

  const emailed = new Set((await db.outreachMessage.findMany({ where: { template: TEMPLATE, channel: "email", status: "sent" }, select: { churchId: true } })).map((r) => r.churchId));

  let updated = 0, sent = 0, failed = 0, noEmail = 0;
  for (const r of rows) {
    const plan = PLAN_NAME[r.plan] ?? r.plan;
    const admin = await mainAdmin(r.churchId);
    console.log(`- ${r.name} | ${r.was} -> ${plan}, renews 25 Dec${r.lapsed ? " (restored)" : ""} | email: ${admin && real(admin.email) ? admin.email : "NONE"}${emailed.has(r.churchId) ? " (already emailed)" : ""}`);
    if (!APPLY) continue;

    await db.subscription.update({
      where: { churchId: r.churchId },
      data: {
        ...(r.lapsed ? { plan: r.plan, interval: "monthly", periodStart: new Date(), autoRenew: false } : {}),
        status: "active",
        renewsAt: NEW_RENEWAL,
        renewalRemindersSent: { set: ["7"] },
        renewalFailures: 0,
        ownerAlertedFor: null,
      },
    });
    updated++;
    await logBillingEvent(r.churchId, {
      kind: "reminder",
      title: r.lapsed ? `Christmas promo: restored to ${plan}, renews 25 Dec` : "Christmas promo: renewal moved to 25 Dec",
      detail: `Was ${r.was}.`,
    });

    const code = await couponFor(r.churchId);
    console.log(`  code ${code}`);
    if (emailed.has(r.churchId)) continue;
    if (!admin || !real(admin.email)) { noEmail++; continue; }
    const res = await sendOutreach({ churchId: r.churchId, userId: admin.id, channel: "email", template: TEMPLATE, subject: SUBJECT, body: body(plan, r.lapsed, code) });
    if (res.ok) sent++;
    else { failed++; console.log(`  EMAIL FAILED ${r.name}: ${res.error ?? res.status}`); }
  }

  // Switch the Christmas sale on. Its own dates (20 Dec - 4 Jan) still decide when everyone else gets it.
  const pc = await db.platformConfig.findUnique({ where: { id: "default" }, select: { promotions: true } });
  const promos = (pc?.promotions ?? {}) as Record<string, Record<string, unknown>>;
  console.log(`Sale now: ${JSON.stringify(promos.planSale)}`);
  if (APPLY && promos.planSale && promos.planSale.on !== true) {
    await db.platformConfig.update({ where: { id: "default" }, data: { promotions: { ...promos, planSale: { ...promos.planSale, on: true } } } });
    console.log("Sale switched ON (starts for everyone on its start date).");
  }

  console.log(`\nChurches: ${rows.length}`);
  if (APPLY) console.log(`Updated: ${updated}   Emailed: ${sent}   Email failed: ${failed}   No email: ${noEmail}`);
  else console.log(`\n--- EMAIL PREVIEW (restored church) ---\nSubject: ${SUBJECT}\n\n${body("Starter", true, "XMAS40-ABCDE")}`);
}

main().catch((e) => { console.error(e); process.exit(1); }).finally(() => db.$disconnect());
