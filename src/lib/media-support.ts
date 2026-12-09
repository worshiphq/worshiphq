import "server-only";
import { db } from "@/lib/db";
import { recordPlanPayment } from "@/lib/billing/payments";
import { openSealedMetadata, type PaystackTxn } from "@/lib/billing/checkout-seal";

/**
 * Supporting WorshipHQ Live while it is free for every church. A support gift is voluntary: it does not buy time (Live
 * is already free) and it is not tied to a plan. It makes the church a SUPPORTER for life, which unlocks the
 * supporter-only features in the desktop app. Recorded as a PlanPayment with plan "support" (no schema change).
 */

/** The quick amounts (cedis) on the Support button. A church can also type its own amount, from the minimum up. */
export const SUPPORT_AMOUNTS_GHS = [20, 40, 100] as const;
export const SUPPORT_MIN_GHS = 10;
export const SUPPORT_MAX_GHS = 10000;

/** A whole number of cedis, from the minimum to the maximum. */
export function isSupportAmount(n: unknown): n is number {
  return typeof n === "number" && Number.isInteger(n) && n >= SUPPORT_MIN_GHS && n <= SUPPORT_MAX_GHS;
}

/**
 * Is this church a supporter? Yes when it gave a support gift, or paid for Live (plan "media") while it was free for
 * everyone - that is a gift in all but name (the church that paid GHS 40 on 9 Dec 2026 counts).
 */
export async function isSupporter(churchId: string): Promise<boolean> {
  const { getPlatformConfig } = await import("@/lib/data/platform-config");
  const { windowEnd } = await import("@/lib/promotions");
  const free = (await getPlatformConfig()).promotions.mediaFree;
  const freeEnd = windowEnd(free);
  const hit = await db.planPayment.findFirst({
    where: {
      churchId,
      status: "paid",
      OR: [
        // A support gift, or one SuperAdmin granted (source "granted", GHS 0).
        { plan: "support" },
        ...(freeEnd ? [{ plan: "media", amountGhs: { gt: 0 }, paidAt: { gte: new Date(`${free.start}T00:00:00Z`), lte: freeEnd } }] : []),
      ],
    },
    select: { id: true },
  });
  return !!hit;
}

export type SupportActivateResult = { ok: true; supporter: true; alreadyProcessed?: boolean } | { ok: false; error: string };

/** Record a successful support gift (sealed by /api/media/checkout). Once per reference: the payment row is the claim. */
export async function activateSupportPayment(txn: PaystackTxn, expectChurchId?: string): Promise<SupportActivateResult> {
  if (txn.status && txn.status !== "success") return { ok: false, error: "Payment not confirmed yet." };
  const reference = String(txn.reference ?? "");
  const sealed = openSealedMetadata(txn);
  if (!reference || !sealed || sealed.kind !== "support") return { ok: false, error: "That payment isn't a WorshipHQ Live support gift." };
  const churchId = String(sealed.churchId ?? "");
  if (!churchId) return { ok: false, error: "That payment isn't a WorshipHQ Live support gift." };
  if (expectChurchId && churchId !== expectChurchId) return { ok: false, error: "That payment belongs to a different church." };

  const amountGhs = Number(txn.amount ?? 0) / 100;
  const rate = Number(sealed.rate) || 0;
  const now = new Date();
  const created = await recordPlanPayment({
    churchId,
    reference,
    plan: "support",
    interval: "monthly",
    amountUsd: Number(sealed.usd) || (rate ? Math.round((amountGhs / rate) * 100) / 100 : 0),
    amountGhs,
    usdToGhsRate: rate,
    kind: "new",
    periodStart: now,
    periodEnd: now, // a gift buys no time
    source: "paystack",
  });
  if (!created) return { ok: true, supporter: true, alreadyProcessed: true };

  try {
    const { sendUpgradeReceipt } = await import("@/lib/billing/receipt");
    await sendUpgradeReceipt(churchId, "WorshipHQ Live support", `₵${amountGhs.toLocaleString()}`, "monthly", reference, {
      amountGhs, discountGhs: 0, from: now, to: now, prorated: false,
    });
  } catch (e) {
    console.error("[media-support] receipt failed:", (e as Error).message);
  }
  return { ok: true, supporter: true };
}
