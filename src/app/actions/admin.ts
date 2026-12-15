"use server";

import { LIVE_CHURCH } from "@/lib/live-church";
import { logAdminAction } from "@/lib/admin-audit";
import { invalidatePlatformConfig } from "@/lib/data/platform-config";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { randomInt } from "node:crypto";
import { db } from "@/lib/db";
import { wholePlatform } from "@/lib/private-churches";
import {
  startGhostSession,
  stopGhostSession,
  clearSession,
  requireSuperAdmin,
  requireSuperAdminOwner,
} from "@/lib/auth";
import { saveMarketingContent, type MarketingContent } from "@/lib/data/site-content";
import { sendSms } from "@/lib/integrations/sms";
import { getAlertPhone } from "@/lib/outreach/owner-alert";
import { addCredits } from "@/lib/sms/credits";
import { isSmsTier } from "@/config/sms";
import { supportEmail } from "@/lib/lockout";
import { ALL_FEATURES, ALWAYS_ON_FEATURES } from "@/lib/plan-gate";
import { createSubaccount, updateSubaccount, listBanks, resolveAccount } from "@/lib/integrations/paystack";
import { env } from "@/lib/env";
import { notifyPaymentRequest, alertChurchAdmins, maskAccount, type PaymentRequestEvent } from "@/lib/giving/notify";
import { isVerified, CHANGE_HOLD_HOURS, VERIFICATION_CHECKS } from "@/lib/giving/verification";
import { saveGivingSettings } from "@/lib/giving/settings";
import { isFeeMode } from "@/lib/giving/fees";
import { GIVING_PAUSED_INREVIEW_MESSAGE } from "@/lib/giving/availability";
import { sendEmail } from "@/lib/integrations/email";
import { escapeHtml } from "@/lib/html";

/**
 * One-time outreach: tell every church currently awaiting online-giving approval that approvals are paused,
 * so they are not left watching a request that looks stuck. Emails each church's Owner/Admin (plus the contact
 * email on the request, if any). Idempotent per church: a church that already got this notice is skipped, so
 * clicking the button twice never double-sends. Runs on the server, so it sends for real through Brevo.
 */
const GIVING_PAUSE_NOTICE_NAME = "Online giving approvals paused";

export async function notifyGivingApplicantsOfPause(): Promise<{ ok: boolean; notified: number; skipped: number; error?: string }> {
  await requireSuperAdmin();
  await logAdminAction("notifyGivingApplicantsOfPause", {});
  const reqs = await db.paymentRequest.findMany({
    where: { status: { in: ["pending", "scheduled", "in_progress"] } },
    select: { churchId: true, contactEmail: true, church: { select: { name: true } } },
    orderBy: { createdAt: "asc" },
  });

  let notified = 0;
  let skipped = 0;
  const seen = new Set<string>();
  for (const r of reqs) {
    if (seen.has(r.churchId)) continue; // one notice per church even with multiple requests
    seen.add(r.churchId);

    // Skip a church already told (so re-running the button is safe).
    const already = await db.communication.findFirst({ where: { churchId: r.churchId, name: GIVING_PAUSE_NOTICE_NAME } });
    if (already) { skipped++; continue; }

    const admins = await db.user.findMany({ where: { churchId: r.churchId, role: { in: ["Owner", "Admin"] } }, select: { email: true } });
    const to = [...new Set([...admins.map((a) => a.email), r.contactEmail].filter((e): e is string => !!e))];
    if (!to.length) { skipped++; continue; }

    const res = await sendEmail({
      to,
      subject: "Update on your WorshipHQ online giving request",
      html: `<div style="font-family:system-ui,sans-serif;max-width:520px;margin:0 auto;line-height:1.5">
        <h2 style="margin:0 0 12px;color:#0d7377">Your online giving request</h2>
        <p>${escapeHtml(GIVING_PAUSED_INREVIEW_MESSAGE)}</p>
        <p style="margin-top:18px;color:#999;font-size:12px">This is a one-time update from WorshipHQ about ${escapeHtml(r.church?.name ?? "your church")}. No reply is needed.</p>
      </div>`,
      log: { churchId: r.churchId, name: GIVING_PAUSE_NOTICE_NAME, segment: "giving-pause" },
    });
    if (res.ok) notified++; else skipped++;
  }
  return { ok: true, notified, skipped };
}

/**
 * Manually run all scheduled automations now (platform owner only). Useful to
 * verify sends without waiting for the daily cron. Fires every timezone-gated
 * task regardless of the hour (same as the daily batch).
 */
export async function runAutomationsNow() {
  await requireSuperAdmin();
  await logAdminAction("runAutomationsNow", {});
  const { runDailyAutomations } = await import("@/lib/automations/dispatch");
  const summary = await wholePlatform(() => runDailyAutomations(new Date(), false, true));
  return { ok: true as const, summary };
}

// ── Auth (signing in lives in admin-auth.ts) ──
/**
 * Permanently remove finished entries from the access log. Owner only, and only when the owner presses the button.
 * An entry still in use is kept, because a live session inside a church is checked against its row. The clearing
 * itself stays on record in the audit log.
 */
export async function clearAccessLog(): Promise<{ ok: true; count: number } | { ok: false; error: string }> {
  await requireSuperAdminOwner();
  const now = new Date();
  const res = await db.supportAccess.deleteMany({
    where: {
      NOT: [
        { status: "active", OR: [{ until: null }, { until: { gte: now } }] },
        { status: "pending", OR: [{ codeExpires: null }, { codeExpires: { gte: now } }] },
      ],
    },
  });
  await logAdminAction("clearAccessLog", { entriesCleared: res.count });
  revalidatePath("/admin/access");
  return { ok: true, count: res.count };
}

export async function superAdminSignOut() {
  await clearSession();
  redirect("/admin/login");
}

// ── Impersonation ──
// Emergency entry (no code from the church). A reason is required and the entry
// is recorded; the normal route is requestSupportAccess in support-access.ts.
const EMERGENCY_HOURS = 4;

export async function impersonateChurch(churchId: string, formData?: FormData) {
  await requireSuperAdmin();
  await logAdminAction("impersonateChurch", { churchId, formData });
  const reason = String(formData?.get("reason") ?? "").trim().slice(0, 300);
  if (!reason) return;
  const church = await db.church.findUnique({ where: { id: churchId }, select: { id: true } });
  if (!church) return;
  const until = new Date(Date.now() + EMERGENCY_HOURS * 60 * 60_000);
  const rec = await db.supportAccess.create({
    data: { churchId: church.id, method: "emergency", reason, status: "active", startedAt: new Date(), until },
  });
  await startGhostSession(church.id, { until: until.getTime(), rid: rec.id });
  redirect("/app");
}

/** Called from the app shell banner to return to the admin area. */
export async function exitImpersonation() {
  const sa = await requireSuperAdmin();
  if (sa.rid) {
    await db.supportAccess.updateMany({
      where: { id: sa.rid, status: "active" },
      data: { status: "ended", endedAt: new Date() },
    });
  }
  await stopGhostSession();
  redirect("/admin");
}

// ── Church management ──
export async function setChurchSuspended(churchId: string, suspended: boolean) {
  await requireSuperAdmin();
  await logAdminAction("setChurchSuspended", { churchId, suspended });
  await db.church.update({ where: { id: churchId }, data: { suspended } });
  revalidatePath("/admin");
}

const isCarrier = (v: string): v is "hubtel" | "nalo" => v === "hubtel" || v === "nalo";

/** Put one church's texts on Hubtel or Nalo. */
export async function setChurchSmsCarrier(churchId: string, carrier: string) {
  await requireSuperAdmin();
  await logAdminAction("setChurchSmsCarrier", { churchId, carrier });
  if (!isCarrier(carrier)) throw new Error("Choose Hubtel or Nalo.");
  await db.church.update({ where: { id: churchId }, data: { smsProvider: carrier } });
  revalidatePath("/admin/churches");
  revalidatePath("/admin/sms");
}

/** Move every church to one carrier, for when one becomes the only one. */
export async function setAllChurchesSmsCarrier(carrier: string): Promise<{ ok: true; count: number } | { ok: false; error: string }> {
  await requireSuperAdminOwner();
  await logAdminAction("setAllChurchesSmsCarrier", { carrier });
  if (!isCarrier(carrier)) return { ok: false, error: "Choose Hubtel or Nalo." };
  const res = await db.church.updateMany({ where: LIVE_CHURCH, data: { smsProvider: carrier } });
  revalidatePath("/admin/churches");
  revalidatePath("/admin/sms");
  return { ok: true, count: res.count };
}

/** Correct which carrier an already approved sender name belongs to, or record that it is now approved on the other one. */
export async function setSenderIdCarrier(churchId: string, carrier: string) {
  await requireSuperAdmin();
  await logAdminAction("setSenderIdCarrier", { churchId, carrier });
  if (!isCarrier(carrier)) throw new Error("Choose Hubtel or Nalo.");
  await db.church.update({ where: { id: churchId }, data: { smsSenderIdProvider: carrier } });
  revalidatePath("/admin/churches");
}

/**
 * Send a test text under a church's own sender name, before or after approving it. It goes either to the church's
 * Main Admin or to the SuperAdmin pressing the button. WorshipHQ bears the cost: no church credits are used.
 */
export async function sendSenderIdTest(churchId: string, carrier: string, target: "church" | "me"): Promise<{ ok: true } | { ok: false; error: string }> {
  const sa = await requireSuperAdmin();
  await logAdminAction("sendSenderIdTest", { churchId, carrier, target });
  if (!isCarrier(carrier)) return { ok: false, error: "Choose Hubtel or Nalo." };
  const church = await db.church.findUnique({ where: { id: churchId }, select: { name: true, smsSenderId: true } });
  if (!church?.smsSenderId) return { ok: false, error: "This church has not requested a sender name." };
  const carrierName = carrier === "nalo" ? "Nalo" : "Hubtel";

  let phone: string | null | undefined;
  if (target === "church") {
    const owner = await db.user.findFirst({ where: { churchId, role: "Owner" }, orderBy: { createdAt: "asc" }, select: { phone: true } });
    phone = owner?.phone;
    if (!phone) return { ok: false, error: `${church.name}'s Main Admin has no phone number.` };
  } else {
    phone = sa.id
      ? (await db.superAdminUser.findUnique({ where: { id: sa.id }, select: { phone: true } }))?.phone
      : (await getAlertPhone()).phone;
    if (!phone) return { ok: false, error: sa.id ? "Your SuperAdmin account has no phone number. Add one under Admin team." : "No number to text you on. Add your alert number on the Outreach page." };
  }

  const message = target === "church"
    ? `This is a test from WorshipHQ. Your sender name ${church.smsSenderId} is being set up for ${church.name}. No action is needed.`
    : `WorshipHQ test: ${church.name}, sender name ${church.smsSenderId}, sent through ${carrierName}.`;

  const r = await sendSms(phone, message, { heading: null, senderId: church.smsSenderId, carrier, senderCarrier: carrier, international: true });
  if (!r.ok) return { ok: false, error: r.error ?? `${carrierName} did not accept it.` };
  if (r.stubbed) return { ok: false, error: "Nothing was sent: SMS is not connected where this is running." };
  // A number outside Ghana always goes through Nalo, so a Hubtel test to one would prove nothing about the sender.
  if (r.provider !== carrier) return { ok: false, error: `That number went through ${r.provider}, under the WorshipHQ sender, so this did not test ${church.smsSenderId} on ${carrierName}.` };
  return { ok: true };
}

/** Whether the text telling a church about its sender name decision actually went out. */
export type SenderIdNotice = { status: "sent" | "emailed" | "failed" | "no-phone" | "not-connected"; to?: string; error?: string };

/** The same words by email, for a church whose phone a text cannot reach. Null when there is no address or it did not go. */
async function emailChurchInstead(churchId: string, subject: string, message: string, to?: string | null, isPrivate = false): Promise<string | null> {
  const address = to || (await db.user.findFirst({ where: { churchId, role: "Owner" }, orderBy: { createdAt: "asc" }, select: { email: true } }))?.email;
  if (!address) return null;
  const r = await sendEmail({ to: address, subject, churchId, private: isPrivate, html: `<div style="font-family:system-ui,sans-serif;max-width:480px;margin:0 auto;padding:24px;white-space:pre-line">${escapeHtml(message)}</div>` });
  return r.ok && !r.stubbed ? address : null;
}

/** The oldest phone-verified user is who these notices go to, the same person every sender name text reaches. */
async function sendSenderIdNotice(churchId: string, message: string): Promise<SenderIdNotice> {
  const owner = await db.user.findFirst({ where: { churchId, phoneVerified: true }, orderBy: { createdAt: "asc" }, select: { phone: true, email: true } });
  const byEmail = () => emailChurchInstead(churchId, "Your WorshipHQ sender name", message, owner?.email).catch(() => null);
  if (!owner?.phone) {
    const mailed = await byEmail();
    return mailed ? { status: "emailed", to: mailed } : { status: "no-phone" };
  }
  const to = `${owner.phone.replace(/\s/g, "").slice(0, 4)}...${owner.phone.slice(-3)}`;
  try {
    const r = await sendSms(owner.phone, message, { heading: null, churchId });
    if (r.stubbed) return { status: "not-connected", to };
    if (r.ok) return { status: "sent", to };
    const mailed = await byEmail();
    return mailed ? { status: "emailed", to: mailed } : { status: "failed", to, error: r.error ?? "The carrier did not accept it." };
  } catch (e) {
    return { status: "failed", to, error: (e as Error).message };
  }
}

export async function approveSenderId(churchId: string, carrier = "hubtel"): Promise<SenderIdNotice> {
  await requireSuperAdmin();
  await logAdminAction("approveSenderId", { churchId, carrier });
  if (!isCarrier(carrier)) throw new Error("Choose Hubtel or Nalo.");

  const church = await db.church.update({
    where: { id: churchId },
    data: {
      smsSenderIdStatus: "approved",
      smsSenderIdProvider: carrier,
    },
    select: {
      name: true,
      smsSenderId: true,
    },
  });

  const notice = await sendSenderIdNotice(
    churchId,
    `Congratulations!

Your Sender ID "${church.smsSenderId}" has been approved.

You can now use it for SMS broadcasts in WorshipHQ.`,
  );

  revalidatePath("/admin");
  return notice;
}

/**
 * Text a church where its Sender ID request has got to, from a fixed set of templates.
 *
 * Approving and rejecting already texted the church; everything in between was silence, which is
 * what makes people chase. The owner here is the same one those two pick: the oldest
 * phone-verified user on the church.
 */
export async function sendSenderIdUpdate(churchId: string, key: string) {
  await requireSuperAdmin();
  await logAdminAction("sendSenderIdUpdate", { churchId, key });

  const { senderIdUpdate } = await import("@/lib/sms/sender-id-updates");
  const update = senderIdUpdate(key);
  if (!update) return { ok: false as const, error: "Unknown update." };

  const church = await db.church.findUnique({
    where: { id: churchId },
    select: { name: true, smsSenderId: true, smsSenderIdStatus: true },
  });
  if (!church) return { ok: false as const, error: "Church not found." };
  if (!church.smsSenderId) return { ok: false as const, error: "This church has not requested a Sender ID." };

  const owner = await db.user.findFirst({
    where: { churchId, phoneVerified: true },
    orderBy: { createdAt: "asc" },
    select: { phone: true, email: true },
  });

  const body = update.body({ senderId: church.smsSenderId, churchName: church.name });
  const res = owner?.phone ? await sendSms(owner.phone, body, { heading: null }) : { ok: false, error: "No verified phone to text." };
  const emailed = res.ok ? null : await emailChurchInstead(churchId, "Your WorshipHQ sender name", body, owner?.email).catch(() => null);
  // Only move the status once the text or the email actually went, so the record never claims we told
  // them something they were never told.
  if (!res.ok && !emailed) return { ok: false as const, error: res.error || "Could not send the text. Status unchanged." };
  if (update.status && update.status !== church.smsSenderIdStatus) {
    await db.church.update({ where: { id: churchId }, data: { smsSenderIdStatus: update.status } });
  }

  revalidatePath("/admin");
  return { ok: true as const, sent: update.label, emailed: !!emailed };
}

export async function rejectSenderId(churchId: string): Promise<SenderIdNotice> {
  await requireSuperAdmin();
  await logAdminAction("rejectSenderId", { churchId });

  const church = await db.church.update({
    where: { id: churchId },
    data: {
      smsSenderIdStatus: "rejected",
    },
    select: {
      smsSenderId: true,
    },
  });

  const notice = await sendSenderIdNotice(
    churchId,
    `Your Sender ID "${church.smsSenderId}" was not approved.

Please contact WorshipHQ for assistance.

Email: ${supportEmail()}`,
  );

  revalidatePath("/admin");
  return notice;
}

/**
 * Set a church's plan by hand.
 *
 * This used to write only the plan name, which meant a paid plan set here had no renewal date and so
 * never expired: the renewal job skips any subscription without one. A paid plan now always gets a
 * period, so the church shows up on the renewals page and in the renewal reminders like any other.
 *
 *  - Free: no period, nothing to renew.
 *  - A gifted plan ("grace") is a permanent gift by design: only its plan changes, it never expires.
 *  - A paid church that already has time left keeps its date (this is a correction, not a purchase).
 *  - Anyone else gets one month from today. Give longer by recording their payment, or extend it from
 *    the renewals page.
 */
export async function setChurchPlan(churchId: string, plan: string) {
  await requireSuperAdmin();
  await logAdminAction("setChurchPlan", { churchId, plan });
  if (!["free", "starter", "pro", "max"].includes(plan)) return;

  const existing = await db.subscription.findUnique({ where: { churchId } });
  const now = new Date();

  if (plan === "free") {
    await db.subscription.upsert({
      where: { churchId },
      create: { churchId, plan },
      update: { plan, status: existing?.status === "grace" ? "grace" : "active", renewsAt: null, periodStart: null, scheduledPlan: null, scheduledAt: null, cancelAtPeriodEnd: false },
    });
  } else if (existing?.status === "grace") {
    await db.subscription.update({ where: { churchId }, data: { plan } });
  } else {
    const hasTimeLeft = !!existing?.renewsAt && existing.renewsAt.getTime() > now.getTime() && existing.plan !== "free";
    const renewsAt = new Date(now);
    renewsAt.setMonth(renewsAt.getMonth() + 1);
    await db.subscription.upsert({
      where: { churchId },
      create: { churchId, plan, interval: "monthly", status: "active", periodStart: now, renewsAt },
      update: hasTimeLeft
        ? { plan, status: "active" }
        : { plan, interval: "monthly", status: "active", periodStart: now, renewsAt, renewalRemindersSent: { set: [] } },
    });
  }
  revalidatePath("/admin");
  revalidatePath("/admin/renewals");
}

/**
 * One step of resizing a private teaching church to its plan's sample size (see src/lib/teaching/resize.ts).
 * The plan dropdown calls this again and again until `done`. Any other church: done straight away.
 */
export async function stepTeachingResize(churchId: string): Promise<{ done: boolean; members?: number }> {
  await requireSuperAdmin();
  const { isTeachingChurch } = await import("@/config/teaching-churches");
  if (!isTeachingChurch(churchId)) return { done: true };
  const sub = await db.subscription.findUnique({ where: { churchId }, select: { plan: true } });
  const { resizeTeachingChurch } = await import("@/lib/teaching/resize");
  const r = await resizeTeachingChurch(churchId, sub?.plan ?? "free");
  if (r?.done) revalidatePath("/admin");
  return { done: !r || r.done, members: r?.after };
}

export async function grantPlanBypass(churchId: string, plan: string) {
  await requireSuperAdmin();
  await logAdminAction("grantPlanBypass", { churchId, plan });
  const validPlans = ["starter", "pro", "max"];
  if (!validPlans.includes(plan)) return { error: "Invalid plan" };

  const church = await db.church.findUnique({
    where: { id: churchId },
    select: { name: true, id: true },
  });
  if (!church) return { error: "Church not found" };

  const owner = await db.user.findFirst({
    where: { churchId, role: "Owner" },
    select: { phone: true, name: true, email: true },
  });

  // crypto, not Math.random(): this code unlocks a paid plan, and Math.random() is predictable.
  const code = String(randomInt(100000, 1000000));

  await db.subscription.upsert({
    where: { churchId },
    create: { churchId, plan: "free", bypassPlan: plan, bypassCode: code },
    update: { bypassPlan: plan, bypassCode: code },
  });

  if (owner) {
    const planNames: Record<string, string> = { starter: "Starter", pro: "Pro", max: "Max" };
    const text = `You've been granted a free upgrade to the ${planNames[plan]} plan! Go to Settings → Billing and enter code: ${code} to activate.`;
    const r = owner.phone ? await sendSms(owner.phone, text, { heading: null }) : null;
    if (!r?.ok) await emailChurchInstead(churchId, "Your WorshipHQ upgrade code", text, owner.email, true).catch(() => null);
  }

  revalidatePath("/admin");
  return { ok: true, code, phone: owner?.phone ?? null };
}

export async function grantSmsCredits(churchId: string, credits: number) {
  await requireSuperAdmin();
  await logAdminAction("grantSmsCredits", { churchId, credits });
  if (!credits || !Number.isFinite(credits)) return;
  await addCredits(churchId, Math.round(credits), "bonus", { note: "Granted by WorshipHQ" });
  revalidatePath("/admin");
}

/**
 * Take SMS credits back - granted by mistake, or granted against a payment that never came.
 *
 * Clamped to what the church actually holds, so a removal can never push a balance negative and
 * leave them unable to send even after they pay. Recorded as a signed row in SmsTransaction like
 * every other movement, so the history still adds up.
 *
 * The church sees only that credits were removed. The reason is the owner's record, written to
 * `adminNote` which no church-facing page reads, because "they never paid for these" is a note to
 * self and not something to put in front of a customer.
 */
export async function removeSmsCredits(churchId: string, credits: number, reason?: string) {
  const who = await requireSuperAdmin();
  await logAdminAction("removeSmsCredits", { churchId, credits, reason });
  const want = Math.round(Math.abs(Number(credits)));
  if (!want || !Number.isFinite(want)) return { ok: false as const, error: "Enter how many to remove." };

  const church = await db.church.findUnique({ where: { id: churchId }, select: { smsCredits: true, name: true } });
  if (!church) return { ok: false as const, error: "Church not found." };
  if (church.smsCredits <= 0) return { ok: false as const, error: `${church.name} has no credits to remove.` };

  const taken = Math.min(want, church.smsCredits);
  const why = reason?.trim();
  const { balance } = await addCredits(churchId, -taken, "refund", {
    note: "Credits removed by WorshipHQ",
    adminNote: why ? `${why} - ${who.email}` : `Removed by ${who.email}`,
    source: "manual",
  });

  revalidatePath("/admin");
  revalidatePath("/admin/sms");
  return { ok: true as const, taken, balance, clamped: taken < want };
}

export async function deleteChurch(churchId: string) {
  await requireSuperAdmin();
  await logAdminAction("deleteChurch", { churchId });
  const church = await db.church.findUnique({ where: { id: churchId }, select: { isDemo: true } });
  if (!church || church.isDemo) return; // never delete the demo church
  await db.church.delete({ where: { id: churchId } });
  revalidatePath("/admin");
}

// ── Platform pricing ──
export async function updatePlatformPricing(
  currency: string,
  currencySymbol: string,
  planPrices: Record<string, { monthly: number; yearly: number }>,
  usdToGhsRate?: number,
) {
  await requireSuperAdmin();
  await logAdminAction("updatePlatformPricing", { currency, currencySymbol, planPrices, usdToGhsRate });
  const rate = usdToGhsRate && usdToGhsRate > 0 ? usdToGhsRate : undefined;
  await db.platformConfig.upsert({
    where: { id: "default" },
    update: { currency, currencySymbol, planPrices: planPrices as object, ...(rate ? { usdToGhsRate: rate } : {}) },
    create: { id: "default", currency, currencySymbol, planPrices: planPrices as object, usdToGhsRate: rate ?? 12.0 },
  }); invalidatePlatformConfig();
  revalidatePath("/admin/pricing");
  revalidatePath("/app/settings");
  revalidatePath("/", "layout");
}

/**
 * Save the full plan definitions - names, taglines, limits, marketing bullets
 * AND which features each plan unlocks. Prices are written alongside so one
 * save updates the marketing site, sign-up, billing and feature gating together.
 */
export async function updatePlanDefinitions(input: {
  currency: string;
  currencySymbol: string;
  usdToGhsRate?: number;
  plans: Array<{
    id: string;
    name: string;
    tagline: string;
    monthly: number;
    yearly: number;
    ghsMonthly?: number;
    ghsYearly?: number;
    membersLabel: string;
    memberLimit: number;
    teamUsers: number;
    givingPercent?: number;
    givingCap?: number;
    featured: boolean;
    cta: string;
    marketingFeatures: string[];
    features: string[];
  }>;
}) {
  await requireSuperAdmin();
  await logAdminAction("updatePlanDefinitions", { input });

  const VALID = ["free", "starter", "pro", "max"];
  const planDefs: Record<string, unknown> = {};
  const planPrices: Record<string, { monthly: number; yearly: number; ghsMonthly?: number; ghsYearly?: number }> = {};

  for (const p of input.plans) {
    if (!VALID.includes(p.id)) continue;
    const monthly = Math.max(0, Number(p.monthly) || 0);
    const yearly = Math.max(0, Number(p.yearly) || 0);
    // Fixed cedi prices for churches in Ghana. Left out when blank, so they pay the dollar price converted.
    const ghsMonthly = Math.max(0, Math.round(Number(p.ghsMonthly) || 0));
    const ghsYearly = Math.max(0, Math.round(Number(p.ghsYearly) || 0));
    planPrices[p.id] = { monthly, yearly, ...(ghsMonthly ? { ghsMonthly } : {}), ...(ghsYearly ? { ghsYearly } : {}) };
    planDefs[p.id] = {
      name: String(p.name || p.id).slice(0, 40),
      tagline: String(p.tagline || "").slice(0, 120),
      membersLabel: String(p.membersLabel || "").slice(0, 60),
      // -1 means unlimited
      memberLimit: Number.isFinite(Number(p.memberLimit)) ? Number(p.memberLimit) : -1,
      teamUsers: Number.isFinite(Number(p.teamUsers)) ? Number(p.teamUsers) : -1,
      givingPercent: Math.max(0, Math.min(Number(p.givingPercent) || 0, 100)),
      givingCap: Math.max(0, Number(p.givingCap) || 0),
      featured: Boolean(p.featured),
      cta: String(p.cta || "Choose plan").slice(0, 40),
      marketingFeatures: (p.marketingFeatures ?? [])
        .map((f) => String(f).trim()).filter(Boolean).slice(0, 20),
      features: [...new Set([...ALWAYS_ON_FEATURES, ...(p.features ?? []).map((f) => String(f).trim()).filter(Boolean)])],
      // Every feature the editor showed at this save, so a feature added later can follow its built-in tier.
      knownFeatures: ALL_FEATURES,
    };
  }

  if (Object.keys(planDefs).length === 0) {
    return { ok: false as const, error: "No valid plans supplied." };
  }

  const rate = input.usdToGhsRate && input.usdToGhsRate > 0 ? input.usdToGhsRate : undefined;
  await db.platformConfig.upsert({
    where: { id: "default" },
    update: {
      currency: input.currency,
      currencySymbol: input.currencySymbol,
      planPrices: planPrices as object,
      planDefs: planDefs as object,
      ...(rate ? { usdToGhsRate: rate } : {}),
    },
    create: {
      id: "default",
      currency: input.currency,
      currencySymbol: input.currencySymbol,
      planPrices: planPrices as object,
      planDefs: planDefs as object,
      usdToGhsRate: rate ?? 12.0,
    },
  }); invalidatePlatformConfig();

  // Everything that reads plans: marketing, sign-up, the app shell and settings.
  revalidatePath("/admin/pricing");
  revalidatePath("/pricing");
  revalidatePath("/sign-up");
  revalidatePath("/app/settings");
  revalidatePath("/", "layout");
  return { ok: true as const };
}

// ── Marketing content ──
export async function saveMarketing(formData: FormData) {
  await requireSuperAdmin();
  await logAdminAction("saveMarketing", { formData });
  const heroSubhead = String(formData.get("heroSubhead") ?? "").trim();

  // Testimonials arrive as parallel indexed fields.
  const quotes = formData.getAll("t_quote").map(String);
  const names = formData.getAll("t_name").map(String);
  const roles = formData.getAll("t_role").map(String);
  const churches = formData.getAll("t_church").map(String);
  const testimonials = quotes
    .map((quote, i) => ({
      quote: quote.trim(),
      name: (names[i] ?? "").trim(),
      role: (roles[i] ?? "").trim(),
      church: (churches[i] ?? "").trim(),
    }))
    .filter((t) => t.quote && t.name);

  // The landing page numbers: shown or hidden, and an optional figure of the SuperAdmin's own (blank = the real one).
  const { STAT_KEYS, normalizeStatSettings, getRealStats, shownValue } = await import("@/lib/data/landing-stats");
  const [{ getMarketingContent }, real] = await Promise.all([import("@/lib/data/site-content"), getRealStats()]);
  const before = (await getMarketingContent()).stats;
  const stats = normalizeStatSettings(Object.fromEntries(STAT_KEYS.map((k) => {
    const raw = String(formData.get(`stat_${k}`) ?? "").replace(/[^0-9]/g, "");
    const show = formData.get(`stat_${k}_show`) === "on";
    if (!raw) return [k, { show, override: null, realAtSet: null }]; // blank = live data
    const typed = Number(raw);
    // The box shows today's grown figure. Saving that same figure keeps the original starting point, so it keeps growing.
    if (before[k].override != null && typed === shownValue(k, real, before[k])) return [k, { ...before[k], show }];
    return [k, { show, override: typed, realAtSet: real[k] }];
  })));
  const contactPhone = String(formData.get("contactPhone") ?? "").replace(/[^0-9+ ]/g, "").trim().slice(0, 20);
  const content: MarketingContent = { heroSubhead, testimonials, stats, contactPhone };
  await saveMarketingContent(content);
  revalidatePath("/admin/content");
  revalidatePath("/", "layout");
}

// ── Announcements / broadcast ──
export async function createAnnouncement(formData: FormData) {
  await requireSuperAdmin();
  await logAdminAction("createAnnouncement", { formData });
  const title = String(formData.get("title") ?? "").trim();
  const body = String(formData.get("body") ?? "").trim();
  const level = String(formData.get("level") ?? "info").trim() || "info";
  if (!title || !body) return;
  const endsRaw = String(formData.get("endsAt") ?? "").trim();
  const endsAt = endsRaw ? new Date(endsRaw) : null;
  await db.announcement.create({
    data: { title, body, level, active: true, endsAt: endsAt && !isNaN(endsAt.getTime()) ? endsAt : null },
  });
  revalidatePath("/admin/broadcast");
}

export async function toggleAnnouncement(id: string, active: boolean) {
  await requireSuperAdmin();
  await logAdminAction("toggleAnnouncement", { id, active });
  await db.announcement.update({ where: { id }, data: { active } });
  revalidatePath("/admin/broadcast");
}

export async function deleteAnnouncement(id: string) {
  await requireSuperAdmin();
  await logAdminAction("deleteAnnouncement", { id });
  await db.announcement.delete({ where: { id } });
  revalidatePath("/admin/broadcast");
}

// ── Payment requests ──
export async function updatePaymentRequest(id: string, formData: FormData): Promise<{ notified: string[] }> {
  await requireSuperAdmin();
  await logAdminAction("updatePaymentRequest", { id, formData });
  const status = String(formData.get("status") ?? "").trim();
  const adminNotes = String(formData.get("adminNotes") ?? "").trim();
  const meetingDateStr = String(formData.get("meetingDate") ?? "").trim();
  const meetingType = String(formData.get("meetingType") ?? "").trim();
  const ussdCode = String(formData.get("ussdCode") ?? "").trim();
  const portalUrl = String(formData.get("portalUrl") ?? "").trim();
  const paystackSubId = String(formData.get("paystackSubId") ?? "").trim();

  const before = await db.paymentRequest.findUnique({
    where: { id },
    select: { status: true, meetingDate: true, meetingType: true, contactName: true, contactPhone: true, contactEmail: true, church: { select: { name: true } } },
  });
  const meetingDate = meetingDateStr ? new Date(meetingDateStr) : null;

  const updated = await db.paymentRequest.update({
    where: { id },
    data: {
      status: status || undefined,
      adminNotes: adminNotes || null,
      meetingDate,
      meetingType: meetingType || null,
      ussdCode: ussdCode || null,
      portalUrl: portalUrl || null,
      paystackSubId: paystackSubId || null,
    },
    select: { churchId: true },
  });

  // This code is what actually routes the church's online giving to their own
  // Paystack account (see initializePayment) - keep the Church record in sync
  // so saving it here takes effect immediately, not just as a note on file.
  await db.church.update({
    where: { id: updated.churchId },
    data: { paystackSubaccountCode: paystackSubId || null },
  });

  revalidatePath("/admin/payments");

  // Tell the church when its request moves, or when its meeting changes. Saving notes alone stays silent.
  let notified: string[] = [];
  if (before) {
    const statusChanged = !!status && status !== before.status;
    const meetingChanged = (before.meetingDate?.getTime() ?? 0) !== (meetingDate?.getTime() ?? 0) || (before.meetingType ?? "") !== meetingType;
    let event: PaymentRequestEvent | null = null;
    if (status === "scheduled" && (statusChanged || meetingChanged)) event = { kind: "scheduled", meetingDate, meetingType: meetingType || null };
    else if (statusChanged && status === "in_progress") event = { kind: "in_progress" };
    else if (statusChanged && status === "completed") event = { kind: "completed" };
    else if (statusChanged && status === "declined") event = { kind: "declined", note: adminNotes };
    if (event) {
      const r = await notifyPaymentRequest({ event, churchName: before.church.name, contactName: before.contactName, contactPhone: before.contactPhone, contactEmail: before.contactEmail });
      notified = [r.sms ? "text" : "", r.email ? "email" : ""].filter(Boolean);
    }
  }
  return { notified };
}

/** Save the verification checklist for a payment request. Approving needs every required box ticked. */
export async function saveVerification(id: string, checks: Record<string, boolean>, note?: string): Promise<{ ok: boolean; error?: string }> {
  const sa = await requireSuperAdmin();
  await logAdminAction("saveVerification", { id, checks, note });
  const clean: Record<string, boolean> = {};
  for (const c of VERIFICATION_CHECKS) clean[c.key] = checks?.[c.key] === true;
  await db.paymentRequest.update({
    where: { id },
    data: { verification: { checks: clean, note: (note ?? "").trim().slice(0, 500), by: sa.email, at: new Date().toISOString() } },
  });
  revalidatePath("/admin/payments");
  return { ok: true };
}

/**
 * Approve a church's online-giving setup: create their Paystack subaccount from
 * the bank/MoMo account they submitted, store the ACCT code on the church (so
 * giving starts routing to them), and mark the request completed. The platform
 * split (% WorshipHQ keeps) comes from PlatformConfig.givingPlatformPercent.
 */
export async function approveGivingSetup(id: string): Promise<{ ok: boolean; code?: string; error?: string }> {
  await requireSuperAdmin();
  await logAdminAction("approveGivingSetup", { id });
  const req = await db.paymentRequest.findUnique({
    where: { id },
    include: { church: { select: { id: true, name: true, slug: true, paystackSubaccountCode: true } } },
  });
  if (!req) return { ok: false, error: "Request not found." };
  if (req.church.paystackSubaccountCode) return { ok: false, error: "This church already has a subaccount." };
  if (!req.bankCode || !req.accountNumber || !req.accountName) {
    return { ok: false, error: "This request has no verified settlement account to create a subaccount from." };
  }
  if (!isVerified(req.verification)) return { ok: false, error: "Tick every required box in the verification checklist first. Approving decides where this church's gifts go." };

  // WorshipHQ's cut is applied on each gift (see splitGift), so the subaccount itself always starts at 0%.
  // That way changing a church's split later, or the platform default, never depends on how it was created.
  const percentageCharge = 0;

  const host = env.NEXT_PUBLIC_APP_URL.replace(/^https?:\/\//, "").replace(/\/$/, "");
  const res = await createSubaccount({
    businessName: req.church.name,
    settlementBank: req.bankCode,
    accountNumber: req.accountNumber,
    percentageCharge,
    description: `WorshipHQ giving for ${req.church.name} (${req.church.slug}.${host})`,
    primaryContactEmail: req.contactEmail,
    primaryContactPhone: req.contactPhone,
  });
  if (!res.ok || !res.subaccountCode) return { ok: false, error: res.error ?? "Paystack did not return a subaccount code." };

  await db.paymentRequest.update({
    where: { id },
    data: { paystackSubId: res.subaccountCode, status: "completed" },
  });
  await db.church.update({
    where: { id: req.church.id },
    data: { paystackSubaccountCode: res.subaccountCode },
  });

  revalidatePath("/admin/payments");
  await notifyPaymentRequest({ event: { kind: "completed" }, churchName: req.church.name, contactName: req.contactName, contactPhone: req.contactPhone, contactEmail: req.contactEmail });
  await alertChurchAdmins(req.church.id, `Online giving is now live for ${req.church.name}`, [
    `Online giving is now live for ${req.church.name}.`,
    `Gifts given online now go to: ${req.bankName ?? "your account"} ${maskAccount(req.accountNumber)} (${req.accountName}).`,
    "If this is not what you expected, contact WorshipHQ support right away.",
  ]);
  return { ok: true, code: res.subaccountCode };
}

/** SuperAdmin: WorshipHQ's online giving fee for each plan: a percent of each gift, and an optional cap per gift (0 = no cap). */
export async function setPlanGivingFees(input: Record<string, { percent: number; cap: number }>): Promise<{ ok: boolean; error?: string }> {
  await requireSuperAdmin();
  await logAdminAction("setPlanGivingFees", { input });
  const row = await db.platformConfig.findUnique({ where: { id: "default" }, select: { planDefs: true } });
  const defs = { ...((row?.planDefs && typeof row.planDefs === "object" ? row.planDefs : {}) as Record<string, Record<string, unknown>>) };
  for (const id of ["free", "starter", "pro", "max"]) {
    const v = input[id];
    if (!v) continue;
    defs[id] = {
      ...(defs[id] ?? {}),
      givingPercent: Math.max(0, Math.min(Number(v.percent) || 0, 100)),
      givingCap: Math.max(0, Number(v.cap) || 0),
    };
  }
  await db.platformConfig.upsert({
    where: { id: "default" },
    update: { planDefs: defs as object },
    create: { id: "default", currency: "USD", currencySymbol: "$", planDefs: defs as object },
  }); invalidatePlatformConfig();
  revalidatePath("/admin/payments");
  revalidatePath("/admin/pricing");
  revalidatePath("/app/settings");
  return { ok: true };
}

/** SuperAdmin: set the online-giving fee model (platform split + who bears Paystack's fee). */
export async function setGivingFeeSettings(input: { platformPercent: number; donorBearsFee: boolean; paystackFeePercent: number }) {
  await requireSuperAdmin();
  await logAdminAction("setGivingFeeSettings", { input });
  const platformPercent = Math.max(0, Math.min(Number(input.platformPercent) || 0, 100));
  const paystackFeePercent = Math.max(0, Math.min(Number(input.paystackFeePercent) || 0, 20));
  await db.platformConfig.upsert({
    where: { id: "default" },
    update: { givingPlatformPercent: platformPercent, givingDonorBearsFee: !!input.donorBearsFee, paystackFeePercent },
    create: { id: "default", currency: "USD", currencySymbol: "$", givingPlatformPercent: platformPercent, givingDonorBearsFee: !!input.donorBearsFee, paystackFeePercent },
  }); invalidatePlatformConfig();
  revalidatePath("/admin/payments");
  return { ok: true as const };
}

/** SuperAdmin: set how one church's giving fees work, whatever the church chose. A percent of null goes back to the platform default. */
export async function adminSetChurchGiving(churchId: string, input: { mode?: string; platformPercent?: number | null }): Promise<{ ok: boolean; error?: string }> {
  await requireSuperAdmin();
  await logAdminAction("adminSetChurchGiving", { churchId, input });
  const mode = input.mode;
  if (mode !== undefined && !isFeeMode(mode)) return { ok: false, error: "Choose who pays the fee." };
  let percent: number | null | undefined = undefined;
  if (input.platformPercent !== undefined) {
    percent = input.platformPercent === null ? null : Math.max(0, Math.min(Number(input.platformPercent) || 0, 100));
  }
  try {
    await saveGivingSettings(churchId, { ...(mode ? { mode } : {}), ...(percent !== undefined ? { platformPercent: percent } : {}) });
  } catch {
    return { ok: false, error: "The giving settings table is not in the database yet. Run the database update first." };
  }
  revalidatePath("/admin/payments");
  return { ok: true };
}

// ── Payout account management (SuperAdmin) ──────────────────────────────

/** Banks / MoMo providers for the SuperAdmin edit form (church actions need a church session). */
export async function adminGivingBanks(type: "bank" | "momo") {
  await requireSuperAdmin();
  const res = await listBanks({ type: type === "momo" ? "mobile_money" : "ghipss" });
  return { ok: res.ok, banks: res.banks.map((b) => ({ name: b.name, code: b.code })), error: res.error };
}

export async function adminVerifyAccount(accountNumber: string, bankCode: string) {
  await requireSuperAdmin();
  const num = accountNumber.replace(/\s+/g, "");
  if (!num || !bankCode) return { ok: false as const, error: "Enter an account number and choose a provider." };
  const res = await resolveAccount(num, bankCode);
  if (!res.ok) return { ok: false as const, error: res.error ?? "Could not verify that account." };
  return { ok: true as const, accountName: res.accountName ?? "" };
}

async function loadPayoutRequest(id: string) {
  return db.paymentRequest.findUnique({
    where: { id },
    include: { church: { select: { id: true, name: true, slug: true, paystackSubaccountCode: true, givingBlocked: true } } },
  });
}

const CLEAR_PENDING = {
  pendingSettlementType: null, pendingBankCode: null, pendingBankName: null,
  pendingAccountNumber: null, pendingAccountName: null, pendingAt: null,
} as const;

/** Apply a church's requested payout-account change: update the Paystack subaccount first, then our records. */
export async function approveAccountChange(id: string): Promise<{ ok: boolean; error?: string }> {
  await requireSuperAdmin();
  await logAdminAction("approveAccountChange", { id });
  const req = await loadPayoutRequest(id);
  if (!req) return { ok: false, error: "Request not found." };
  if (!req.pendingBankCode || !req.pendingAccountNumber || !req.pendingAccountName) return { ok: false, error: "There is no pending change." };
  if (!isVerified(req.verification)) return { ok: false, error: "Tick every required box in the verification checklist first. A change redirects this church's gifts." };
  // Held for a day, so the church's other admins (who are emailed when the change is asked for) can object.
  if (req.pendingAt) {
    const releaseAt = req.pendingAt.getTime() + CHANGE_HOLD_HOURS * 3600_000;
    if (Date.now() < releaseAt) {
      return { ok: false, error: `This change is held until ${new Date(releaseAt).toLocaleString("en-GB", { timeZone: "Africa/Accra", weekday: "short", hour: "2-digit", minute: "2-digit", day: "numeric", month: "short" })} so the church's admins can object. Nothing was changed.` };
    }
  }

  const code = req.church.paystackSubaccountCode;
  if (code) {
    const res = await updateSubaccount(code, { settlementBank: req.pendingBankCode, accountNumber: req.pendingAccountNumber });
    if (!res.ok) return { ok: false, error: res.error ?? "Paystack did not accept the new account." };
  }
  await db.paymentRequest.update({
    where: { id },
    data: {
      settlementType: req.pendingSettlementType, bankCode: req.pendingBankCode, bankName: req.pendingBankName,
      accountNumber: req.pendingAccountNumber, accountName: req.pendingAccountName,
      ...CLEAR_PENDING,
    },
  });
  revalidatePath("/admin/payments");
  await notifyPaymentRequest({ event: { kind: "change_approved" }, churchName: req.church.name, contactName: req.contactName, contactPhone: req.contactPhone, contactEmail: req.contactEmail });
  await alertChurchAdmins(req.church.id, `The payout account for ${req.church.name} was changed`, [
    `The account that receives ${req.church.name}'s online gifts was changed.`,
    `New account: ${req.pendingBankName ?? "account"} ${maskAccount(req.pendingAccountNumber)} (${req.pendingAccountName}).`,
    "If you did not expect this, contact WorshipHQ support right away.",
  ]);
  return { ok: true };
}

export async function rejectAccountChange(id: string, note?: string): Promise<{ ok: boolean; error?: string }> {
  await requireSuperAdmin();
  await logAdminAction("rejectAccountChange", { id, note });
  const req = await loadPayoutRequest(id);
  if (!req) return { ok: false, error: "Request not found." };
  await db.paymentRequest.update({
    where: { id },
    data: {
      ...CLEAR_PENDING,
      ...(note?.trim() ? { adminNotes: `${req.adminNotes ? req.adminNotes + "\n" : ""}Change declined: ${note.trim()}` } : {}),
    },
  });
  revalidatePath("/admin/payments");
  return { ok: true };
}

/** Emergency brake (e.g. suspected scam): switch the subaccount OFF at Paystack and block the
 *  church's online giving. Everything is kept so it can be investigated or restored. */
export async function revokeGivingAccess(id: string, reason?: string): Promise<{ ok: boolean; error?: string }> {
  await requireSuperAdmin();
  await logAdminAction("revokeGivingAccess", { id, reason });
  const req = await loadPayoutRequest(id);
  if (!req) return { ok: false, error: "Request not found." };

  const code = req.church.paystackSubaccountCode;
  if (code) {
    const res = await updateSubaccount(code, { active: false });
    if (!res.ok) return { ok: false, error: res.error ?? "Paystack did not deactivate the subaccount. Nothing was changed." };
  }
  await db.church.update({ where: { id: req.church.id }, data: { givingBlocked: true } });
  await db.paymentRequest.update({
    where: { id },
    data: { status: "revoked", ...(reason?.trim() ? { adminNotes: `${req.adminNotes ? req.adminNotes + "\n" : ""}Revoked: ${reason.trim()}` } : {}) },
  });
  revalidatePath("/admin/payments");
  return { ok: true };
}

export async function restoreGivingAccess(id: string): Promise<{ ok: boolean; error?: string }> {
  await requireSuperAdmin();
  await logAdminAction("restoreGivingAccess", { id });
  const req = await loadPayoutRequest(id);
  if (!req) return { ok: false, error: "Request not found." };

  const code = req.church.paystackSubaccountCode;
  if (code) {
    const res = await updateSubaccount(code, { active: true });
    if (!res.ok) return { ok: false, error: res.error ?? "Paystack did not reactivate the subaccount." };
  }
  await db.church.update({ where: { id: req.church.id }, data: { givingBlocked: false } });
  await db.paymentRequest.update({ where: { id }, data: { status: "completed" } });
  revalidatePath("/admin/payments");
  return { ok: true };
}

/**
 * Delete a church's payout account. It goes to the recycle bin, not away: the Paystack subaccount is switched OFF (so
 * nothing can be paid to it, and Paystack has no delete for subaccounts anyway) and the church's giving stops, but the
 * record and the subaccount code are kept, so a mistake can be undone with "Restore".
 */
export async function deletePaymentAccount(id: string): Promise<{ ok: boolean; error?: string }> {
  await requireSuperAdmin();
  await logAdminAction("deletePaymentAccount", { id });
  const req = await loadPayoutRequest(id);
  if (!req) return { ok: false, error: "Request not found." };
  if (req.status === "trashed") return { ok: false, error: "This account is already in the recycle bin." };

  const code = req.church.paystackSubaccountCode;
  if (code) {
    const res = await updateSubaccount(code, { active: false });
    if (!res.ok) return { ok: false, error: res.error ?? "Paystack did not deactivate the subaccount. Nothing was deleted." };
  }
  await db.church.update({ where: { id: req.church.id }, data: { paystackSubaccountCode: null, givingBlocked: false } });
  await db.paymentRequest.update({
    where: { id },
    data: {
      status: "trashed",
      // Kept so Restore can switch the same subaccount back on.
      paystackSubId: req.paystackSubId ?? code ?? null,
      adminNotes: `${req.adminNotes ? req.adminNotes + "\n" : ""}Deleted by WorshipHQ on ${new Date().toISOString().slice(0, 10)}. In the recycle bin.`,
    },
  });
  revalidatePath("/admin/payments");
  return { ok: true };
}

/** Undo a delete: switch the subaccount back on and give the church its payout account again. */
export async function restorePaymentAccount(id: string): Promise<{ ok: boolean; error?: string }> {
  await requireSuperAdmin();
  await logAdminAction("restorePaymentAccount", { id });
  const req = await loadPayoutRequest(id);
  if (!req) return { ok: false, error: "Request not found." };
  if (req.status !== "trashed") return { ok: false, error: "This account is not in the recycle bin." };

  const code = req.paystackSubId;
  if (code) {
    const res = await updateSubaccount(code, { active: true });
    if (!res.ok) return { ok: false, error: res.error ?? "Paystack did not switch the subaccount back on. Nothing was changed." };
    await db.church.update({ where: { id: req.church.id }, data: { paystackSubaccountCode: code } });
  }
  await db.paymentRequest.update({ where: { id }, data: { status: code ? "completed" : "pending" } });
  revalidatePath("/admin/payments");
  return { ok: true };
}

/** Remove a recycle-bin entry for good. The Paystack subaccount stays switched off. */
export async function purgePaymentAccount(id: string): Promise<{ ok: boolean; error?: string }> {
  await requireSuperAdmin();
  await logAdminAction("purgePaymentAccount", { id });
  const req = await db.paymentRequest.findUnique({ where: { id }, select: { status: true } });
  if (!req) return { ok: false, error: "Request not found." };
  if (req.status !== "trashed") return { ok: false, error: "Only an account in the recycle bin can be deleted for good." };
  await db.paymentRequest.delete({ where: { id } });
  revalidatePath("/admin/payments");
  return { ok: true };
}

/** SuperAdmin edits the church's payout account directly (after verifying the new name). */
export async function adminEditPaymentAccount(id: string, formData: FormData): Promise<{ ok: boolean; error?: string }> {
  await requireSuperAdmin();
  await logAdminAction("adminEditPaymentAccount", { id, formData });
  const req = await loadPayoutRequest(id);
  if (!req) return { ok: false, error: "Request not found." };

  const settlementType = String(formData.get("settlementType") ?? "").trim();
  const bankCode = String(formData.get("bankCode") ?? "").trim();
  const bankName = String(formData.get("bankName") ?? "").trim();
  const accountNumber = String(formData.get("accountNumber") ?? "").replace(/\s+/g, "");
  const accountName = String(formData.get("accountName") ?? "").trim();
  if (!(settlementType && bankCode && accountNumber && accountName)) return { ok: false, error: "Verify the account name before saving." };

  const code = req.church.paystackSubaccountCode;
  if (code) {
    const res = await updateSubaccount(code, { settlementBank: bankCode, accountNumber });
    if (!res.ok) return { ok: false, error: res.error ?? "Paystack did not accept the new account." };
  }
  await db.paymentRequest.update({
    where: { id },
    data: { settlementType, bankCode, bankName: bankName || null, accountNumber, accountName, ...CLEAR_PENDING },
  });
  revalidatePath("/admin/payments");
  return { ok: true };
}

// ── SMS pricing tiers ──

/** Set the site-wide SMS pricing tier (applies to every church without an override). */
export async function setPlatformSmsTier(tier: string) {
  await requireSuperAdmin();
  await logAdminAction("setPlatformSmsTier", { tier });
  if (!isSmsTier(tier)) return { ok: false as const, error: "Invalid tier." };
  await db.platformConfig.upsert({
    where: { id: "default" },
    update: { smsTier: tier },
    create: { id: "default", smsTier: tier },
  }); invalidatePlatformConfig();
  revalidatePath("/admin/pricing");
  revalidatePath("/app/communications/credits");
  return { ok: true as const };
}

/** Override (or clear) a single church's SMS tier. Empty string = inherit default. */
export async function setChurchSmsTier(churchId: string, tier: string) {
  await requireSuperAdmin();
  await logAdminAction("setChurchSmsTier", { churchId, tier });
  const value = isSmsTier(tier) ? tier : null;
  await db.church.update({ where: { id: churchId }, data: { smsTier: value } });
  revalidatePath("/admin");
  return { ok: true as const };
}

/**
 * Put a church on a plan for a stated length of time, and record it in their billing history either as a gift or
 * as money received outside the app (cash, bank transfer, Mobile Money to you directly). The term can be any number
 * of months, so 3 years is 36 and 5 years is 60. If the church is already on that plan the time is added to the end
 * of what they have, so nobody loses days.
 */
export async function recordChurchPlan(input: {
  churchId: string;
  plan: string;
  months: number;
  mode: "gift" | "paid";
  /** What was actually received now, in GHS (only for mode "paid"). */
  amountGhs?: number;
  /** The price agreed for the whole term, after any discount. More than amountGhs means a balance is still owed. Left out = paid in full. */
  agreedGhs?: number;
  /** How much was taken off the standard price (shown on the receipt). */
  discountGhs?: number;
  /** Who paid, as it should read on the receipt ("Received from"). Left out = the church's Owner. */
  receivedFrom?: string;
  receivedFromEmail?: string;
  /** How it was paid, for example "Mobile Money" or "Bank transfer". */
  method?: string;
  note?: string;
  /**
   * false = the church is already on this plan with time left, and you only want the payment written down
   * (for example a church you switched on before the money arrived). Their dates stay exactly as they are.
   */
  extend?: boolean;
  /** Email (and text) the church a PDF receipt for this. */
  sendReceipt?: boolean;
}): Promise<{ ok: true; renewsAt: string; receipt?: { id: string; number: string; balance: number } } | { ok: false; error: string }> {
  await requireSuperAdmin();
  await logAdminAction("recordChurchPlan", { input });
  const plans = ["starter", "pro", "max"];
  if (!plans.includes(input.plan)) return { ok: false, error: "Choose a plan." };
  const months = Math.round(Number(input.months));
  if (!Number.isFinite(months) || months < 1 || months > 120) return { ok: false, error: "Choose a length between 1 and 120 months." };
  const church = await db.church.findUnique({ where: { id: input.churchId }, select: { id: true, name: true } });
  if (!church) return { ok: false, error: "Church not found." };
  const paid = input.mode === "paid";
  const amountGhs = paid ? Math.round((Number(input.amountGhs) || 0) * 100) / 100 : 0;
  if (paid && amountGhs <= 0) return { ok: false, error: "Enter how much they paid." };
  const agreedGhs = paid ? Math.round((Number(input.agreedGhs) || amountGhs) * 100) / 100 : 0;
  const discountGhs = paid ? Math.max(0, Math.round((Number(input.discountGhs) || 0) * 100) / 100) : 0;
  if (paid && amountGhs > agreedGhs + 0.005) return { ok: false, error: "They cannot have paid more than the price for this term." };
  const balanceGhs = paid ? Math.round(Math.max(agreedGhs - amountGhs, 0) * 100) / 100 : 0;

  const config = await db.platformConfig.findUnique({ where: { id: "default" }, select: { usdToGhsRate: true, planPrices: true } });
  const rate = config?.usdToGhsRate ?? 12;
  const prices = ((config?.planPrices as Record<string, { monthly: number; yearly: number }> | null) ?? {})[input.plan];
  const listUsd = prices ? (months >= 12 ? (prices.yearly / 12) * months : prices.monthly * months) : 0;

  const sub = await db.subscription.findUnique({ where: { churchId: church.id } });
  const now = new Date();
  const sameAndActive = sub && sub.plan === input.plan && sub.renewsAt && sub.renewsAt > now;
  const extend = input.extend !== false;
  if (!extend && !sameAndActive) return { ok: false, error: "That church is not on this plan right now, so there is nothing to attach the payment to. Leave \"add the time\" ticked." };
  const start = extend ? (sameAndActive ? sub!.renewsAt! : now) : new Date(sub!.renewsAt!);
  const end = new Date(start);
  if (extend) end.setMonth(end.getMonth() + months);
  else start.setMonth(start.getMonth() - months); // the period this payment covers ends where their plan already ends

  if (extend) await db.subscription.upsert({
    where: { churchId: church.id },
    create: { churchId: church.id, plan: input.plan, interval: months >= 12 ? "yearly" : "monthly", status: "active", periodStart: now, renewsAt: end },
    update: {
      plan: input.plan, interval: months >= 12 ? "yearly" : "monthly", status: "active",
      periodStart: sameAndActive ? sub!.periodStart ?? now : now, renewsAt: end,
      bypassPlan: null, bypassCode: null, scheduledPlan: null, scheduledAt: null, cancelAtPeriodEnd: false,
    },
  });

  const reference = `${paid ? "OFFLINE" : "GIFT"}-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  await db.planPayment.create({
    data: {
      churchId: church.id,
      reference,
      plan: input.plan,
      interval: months >= 12 ? "yearly" : "monthly",
      amountUsd: paid ? amountGhs / rate : listUsd, // for a gift this is the value given away
      amountGhs,
      discountUsd: paid ? discountGhs / rate : 0,
      usdToGhsRate: rate,
      kind: "new",
      periodStart: start,
      periodEnd: end,
      source: paid ? "offline" : "granted",
      termMonths: months,
      note: [
        paid ? (input.method ? `Paid by ${input.method}` : "Paid outside the app") : "Gift from WorshipHQ",
        paid && balanceGhs > 0 ? `Part payment of GH₵${amountGhs.toLocaleString("en-GB", { minimumFractionDigits: 2 })} towards GH₵${agreedGhs.toLocaleString("en-GB", { minimumFractionDigits: 2 })}` : "",
        input.note?.trim(),
      ].filter(Boolean).join(". "),
    },
  });

  const planName = input.plan.charAt(0).toUpperCase() + input.plan.slice(1);
  const interval = months >= 12 ? "yearly" : "monthly";
  // A payment you received always gets a receipt you can open and hand over; emailing it is a separate choice.
  let receipt: { id: string; number: string; balance: number } | undefined;
  if (paid) {
    try {
      const { issueUpgradeReceipt } = await import("@/lib/receipts/service");
      const { receiptNumber } = await import("@/lib/receipts/types");
      const issued = await issueUpgradeReceipt({
        churchId: church.id, planName, interval, reference, amount: amountGhs, discount: discountGhs, agreed: agreedGhs,
        from: start, to: end, kind: "upgrade", method: input.method?.trim() || "Paid directly", termMonths: months,
        toName: input.receivedFrom?.trim().slice(0, 120) || undefined, toEmail: input.receivedFromEmail?.trim() || null,
      });
      if (issued) receipt = { id: issued.row.id, number: receiptNumber(issued.row), balance: balanceGhs };
    } catch (e) {
      console.error("[record plan receipt]", (e as Error).message);
    }
  }
  if (input.sendReceipt) {
    const label = months % 12 === 0 ? `${months / 12} year${months === 12 ? "" : "s"}` : `${months} month${months === 1 ? "" : "s"}`;
    try {
      const { sendUpgradeReceipt } = await import("@/lib/billing/receipt");
      await sendUpgradeReceipt(church.id, planName, paid ? `GH₵${amountGhs.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} (${label})` : `Gift (${label})`, interval, reference, {
        amountGhs, from: start, to: end, kind: paid ? "upgrade" : "gift", method: paid ? input.method?.trim() || "Paid directly" : undefined,
      });
    } catch (e) {
      console.error("[record plan receipt]", (e as Error).message);
    }
  }

  revalidatePath("/admin");
  revalidatePath("/admin/revenue");
  revalidatePath("/admin/receipts");
  return { ok: true, renewsAt: end.toISOString(), receipt };
}

/** What the SMS provider charges per credit, used for the SMS profit figures. */
export async function setSmsCostPerCredit(cost: number) {
  await requireSuperAdmin();
  await logAdminAction("setSmsCostPerCredit", { cost });
  const n = Math.round(Number(cost) * 10000) / 10000;
  if (!Number.isFinite(n) || n <= 0 || n > 5) return { ok: false as const, error: "Enter a cost between 0 and 5 cedis." };
  await db.platformConfig.upsert({ where: { id: "default" }, update: { smsCostPerCredit: n }, create: { id: "default", smsCostPerCredit: n } }); invalidatePlatformConfig();
  revalidatePath("/admin/revenue");
  return { ok: true as const };
}

// ── Collections provider switch (which gateway receives WorshipHQ's own collections) ──
export async function switchCollectionsProvider(provider: "paystack" | "hubtel") {
  await requireSuperAdmin();
  await logAdminAction("switchCollectionsProvider", { provider });
  if (provider !== "paystack" && provider !== "hubtel") return { ok: false as const, error: "Unknown provider." };
  const { setCollectionProvider } = await import("@/lib/billing/collection-provider");
  await setCollectionProvider(provider);
  revalidatePath("/admin/payments");
  return { ok: true as const, provider };
}

/* ───── Country change requests (the Main Admin asks in Settings, the SuperAdmin decides) ───── */

export async function approveCountryChange(churchId: string): Promise<SenderIdNotice & { country: string }> {
  await requireSuperAdmin();
  const church = await db.church.findUnique({ where: { id: churchId }, select: { country: true, countryRequested: true } });
  if (!church?.countryRequested) throw new Error("This church has no country change waiting.");
  const to = church.countryRequested;
  await logAdminAction("approveCountryChange", { churchId, from: church.country, to });
  await db.church.update({ where: { id: churchId }, data: { country: to, countryRequested: null, countryRequestedAt: null } });

  // Moving into or out of Ghana changes the kind of SMS credits, at the same value (as Settings does).
  const { isGhana } = await import("@/lib/billing/local-price");
  if (isGhana(to) !== isGhana(church.country)) {
    const { convertCreditsForCountryMove } = await import("@/lib/sms/intl");
    await convertCreditsForCountryMove(churchId, isGhana(to));
  }

  const notice = await sendSenderIdNotice(churchId, `Your church's country has been changed to ${to} on WorshipHQ.\n\nGod Bless You!`);
  revalidatePath("/admin");
  return { ...notice, country: to };
}

export async function rejectCountryChange(churchId: string): Promise<SenderIdNotice> {
  await requireSuperAdmin();
  const church = await db.church.findUnique({ where: { id: churchId }, select: { country: true, countryRequested: true } });
  if (!church?.countryRequested) throw new Error("This church has no country change waiting.");
  await logAdminAction("rejectCountryChange", { churchId, kept: church.country, asked: church.countryRequested });
  await db.church.update({ where: { id: churchId }, data: { countryRequested: null, countryRequestedAt: null } });
  const notice = await sendSenderIdNotice(
    churchId,
    `Your request to change your church's country to ${church.countryRequested} was not approved, so it stays as ${church.country}.\n\nPlease contact WorshipHQ for help.\n\nEmail: ${supportEmail()}`,
  );
  revalidatePath("/admin");
  return notice;
}

/** Approve a church for Ministries (Max): on/off and how many ministries it may run. "Secret" - off by default. */
export async function setChurchMinistries(churchId: string, enabled: boolean, max: number): Promise<{ ok: boolean; error?: string }> {
  await requireSuperAdmin();
  const m = Math.max(0, Math.min(50, Math.round(Number(max) || 0)));
  await logAdminAction("setChurchMinistries", { churchId, enabled: !!enabled, max: m });
  await db.church.update({ where: { id: churchId }, data: { ministriesEnabled: !!enabled, ministriesMax: enabled ? (m || 1) : m } });
  revalidatePath("/admin");
  revalidatePath("/admin/accounts");
  return { ok: true };
}

/**
 * Gift or extend a paid plan for a church, with a length you choose. `months` of 0 means a permanent gift
 * (Gift of Grace - never expires). A number extends on top of any paid time the church still has, so gifting
 * does not shorten what they already paid for. No code for the church to enter: it is live at once.
 */
export async function giftPlan(churchId: string, plan: string, months: number): Promise<{ ok: true; forever: boolean; until: string | null } | { ok: false; error: string }> {
  await requireSuperAdmin();
  if (!["starter", "pro", "max"].includes(plan)) return { ok: false, error: "Choose Starter, Pro or Max." };
  const m = Math.round(Number(months));
  const forever = m === 0;
  if (!forever && ![1, 3, 6, 12, 24].includes(m)) return { ok: false, error: "Choose 1, 3, 6, 12 or 24 months, or Forever." };
  await logAdminAction("giftPlan", { churchId, plan, months: m });

  const existing = await db.subscription.findUnique({ where: { churchId } });
  const now = new Date();

  if (forever) {
    await db.subscription.upsert({
      where: { churchId },
      create: { churchId, plan, status: "grace", interval: "monthly" },
      update: { plan, status: "grace", renewsAt: null, periodStart: null, scheduledPlan: null, scheduledAt: null, cancelAtPeriodEnd: false, renewalRemindersSent: { set: [] } },
    });
    revalidatePath("/admin");
    revalidatePath("/admin/renewals");
    return { ok: true, forever: true, until: null };
  }

  // Extend on top of time the church still has (same plan or not); otherwise start from today.
  const base = existing?.renewsAt && existing.renewsAt.getTime() > now.getTime() && existing.plan !== "free" ? new Date(existing.renewsAt) : new Date(now);
  const until = new Date(base);
  until.setMonth(until.getMonth() + m);
  const freshPeriod = base.getTime() === now.getTime();
  await db.subscription.upsert({
    where: { churchId },
    create: { churchId, plan, interval: "monthly", status: "active", periodStart: now, renewsAt: until },
    update: {
      plan, status: "active", renewsAt: until, scheduledPlan: null, scheduledAt: null, cancelAtPeriodEnd: false,
      ...(freshPeriod ? { periodStart: now, renewalRemindersSent: { set: [] } } : { renewalRemindersSent: { set: [] } }),
    },
  });
  revalidatePath("/admin");
  revalidatePath("/admin/renewals");
  return { ok: true, forever: false, until: until.toISOString() };
}

/** Approve (or withdraw) automatic carrier failover: when on, a church's texts reroute to the backup carrier if its
 *  own carrier is out of funds or down. Off by default, so rerouting never happens without an admin's approval. */
export async function setSmsFailover(on: boolean): Promise<{ ok: true; on: boolean }> {
  await requireSuperAdmin();
  await logAdminAction("setSmsFailover", { on: !!on });
  const { setFailoverOn } = await import("@/lib/sms/failover");
  await setFailoverOn(!!on);
  revalidatePath("/admin/sms");
  return { ok: true, on: !!on };
}
