/**
 * "Welcome to Free" re-engagement email (Dec 2026): a warm, non-pressury note to churches that USED to pay but are
 * now on the free plan (voluntary downgrade or a lapsed renewal). Leads with service, not sales; invites churn
 * feedback; keeps the door open with no pressure. Does NOT mention the holiday sale on purpose.
 *
 *   DRY:  npx tsx --require ./scripts/qa/preload-session.cjs --env-file=.env scripts/welcome-to-free.ts
 *   SEND: ... scripts/welcome-to-free.ts --apply
 *
 * Platform-paid email via Outreach (WorshipHQ pays; replies go to info@). One per church; a re-run skips any church
 * already sent this. The dry run sends nothing - it only counts and samples who would be emailed.
 *
 * Audience: live, not-suspended churches whose plan is EFFECTIVELY free right now (effectivePlan === "free", so a
 * lapsed paid plan counts) AND who have at least one real paid plan payment in their history (amountGhs > 0). That
 * excludes always-free churches, churches on a current trial/gift, and churches still paying.
 */
import { db } from "@/lib/db";
import { LIVE_CHURCH } from "@/lib/live-church";
import { sendOutreach } from "@/lib/outreach/send";
import { effectivePlan } from "@/lib/plan-gate";

const APPLY = process.argv.includes("--apply");
const TEMPLATE = "welcome-to-free";

const SUBJECT = "You're still part of the WorshipHQ family";
const BODY = `Hello {{name}},

We noticed {{church}} is now on the free plan, and that's completely fine. Your members, giving records and attendance are all safe, and you can keep using WorshipHQ free for as long as you like.

If you stepped back because something wasn't working for you, we would genuinely love to know. Just reply to this email and tell us, and we will do our best to help.

And whenever you are ready for bulk SMS, visitor follow-ups and the other tools again, the paid plans are right here waiting. There is no rush at all.

Thank you for being part of WorshipHQ.

God Bless You!`;

const real = (e: string | null | undefined): e is string => !!e && !e.endsWith("@invite.worshiphq.app");

async function mainAdmin(churchId: string) {
  return (await db.user.findFirst({ where: { churchId, role: "Owner" }, orderBy: { createdAt: "asc" }, select: { id: true, name: true, email: true } }))
    ?? (await db.user.findFirst({ where: { churchId, role: "Admin" }, orderBy: { createdAt: "asc" }, select: { id: true, name: true, email: true } }));
}

async function main() {
  console.log(APPLY ? "SENDING\n" : "DRY RUN (nothing sent)\n");

  const churches = await db.church.findMany({ where: { ...LIVE_CHURCH, suspended: false }, select: { id: true, name: true }, orderBy: { name: "asc" } });

  const subs = await db.subscription.findMany({ select: { churchId: true, plan: true, status: true, renewsAt: true } });
  const subByChurch = new Map(subs.map((s) => [s.churchId, s]));

  // Churches that have actually paid us money for a plan at some point.
  const everPaid = new Set(
    (await db.planPayment.findMany({ where: { status: "paid", amountGhs: { gt: 0 } }, select: { churchId: true }, distinct: ["churchId"] })).map((p) => p.churchId),
  );

  const sentIds = new Set(
    (await db.outreachMessage.findMany({ where: { template: TEMPLATE, channel: "email", status: "sent" }, select: { churchId: true } })).map((r) => r.churchId),
  );

  let target = 0, withEmail = 0, noAdmin = 0, noEmail = 0, already = 0, sent = 0, failed = 0;
  const sample: string[] = [];

  for (const c of churches) {
    // Only churches that used to pay and are now effectively on Free.
    if (!everPaid.has(c.id)) continue;
    if (effectivePlan(subByChurch.get(c.id) ?? null) !== "free") continue;
    target++;

    if (sentIds.has(c.id)) { already++; continue; }
    const admin = await mainAdmin(c.id);
    if (!admin) { noAdmin++; continue; }
    if (!real(admin.email)) { noEmail++; continue; }
    withEmail++;
    if (sample.length < 12) sample.push(`${c.name} -> ${admin.name} <${admin.email}>`);
    if (APPLY) {
      const r = await sendOutreach({ churchId: c.id, userId: admin.id, channel: "email", template: TEMPLATE, subject: SUBJECT, body: BODY });
      if (r.ok) sent++;
      else { failed++; console.log(`  FAILED ${c.name}: ${r.error ?? r.status}`); }
    }
  }

  console.log(`Active churches (live, not suspended): ${churches.length}`);
  console.log(`Previously paid, now on Free (target):  ${target}`);
  console.log(`Would email (has a real admin email):   ${withEmail}`);
  console.log(`Already sent this (skipped):            ${already}`);
  console.log(`No admin: ${noAdmin}    No usable email: ${noEmail}`);
  if (!APPLY) {
    console.log(`\nSample recipients:`);
    sample.forEach((s) => console.log(`  ${s}`));
    console.log(`\nAdd --apply to email ${withEmail} churches.`);
  } else {
    console.log(`\nSent: ${sent}    Failed: ${failed}`);
  }
}

main().catch((e) => { console.error(e); process.exit(1); }).finally(() => db.$disconnect());
