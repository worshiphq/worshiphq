import "server-only";
import { db } from "@/lib/db";
import { openSealedMetadata, type PaystackTxn } from "@/lib/billing/checkout-seal";
import { markSenderAddonPaid, forgetSenderIdInUse } from "@/lib/billing/sender-addon";

/**
 * Give what a stand-alone Sender ID add-on payment paid for (the add-on approved after the church had already paid
 * its plan). Only a sealed charge counts: the months, the end date and the church come from our own seal. Once per
 * reference, shared by the webhook and the return-from-checkout check.
 */
export async function activateSenderAddonPayment(txn: PaystackTxn, expectChurchId?: string): Promise<{ ok: true; alreadyProcessed?: boolean; until: string } | { ok: false; error: string }> {
  if (txn.status && txn.status !== "success") return { ok: false, error: "Payment not confirmed yet." };
  const reference = String(txn.reference ?? "");
  const sealed = openSealedMetadata(txn);
  if (!sealed || sealed.kind !== "sender_addon" || !reference) return { ok: false, error: "That payment isn't a Sender ID payment." };
  const churchId = String(sealed.churchId ?? "");
  const until = new Date(String(sealed.until ?? ""));
  if (!churchId || Number.isNaN(until.getTime())) return { ok: false, error: "That payment isn't a Sender ID payment." };
  if (expectChurchId && churchId !== expectChurchId) return { ok: false, error: "That payment belongs to a different church." };

  // The billing event doubles as the once-only claim on this reference.
  const already = await db.billingEvent.findFirst({ where: { churchId, kind: "sender_addon", detail: { contains: reference } }, select: { id: true } }).catch(() => null);
  if (already) return { ok: true, alreadyProcessed: true, until: until.toISOString() };

  const amountGhs = Number(txn.amount ?? 0) / 100;
  await markSenderAddonPaid(churchId, until, `Paid GHS ${amountGhs} on its own (${reference})`);
  forgetSenderIdInUse(churchId);
  try {
    const { logBillingEvent } = await import("@/lib/billing/events");
    await logBillingEvent(churchId, {
      kind: "sender_addon",
      title: `Sender ID add-on paid: GHS ${amountGhs.toLocaleString()}`,
      detail: `Paid up to ${until.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })}. Ref ${reference}`,
    });
  } catch (e) {
    console.error("[billing] sender add-on event failed:", (e as Error).message);
  }
  return { ok: true, until: until.toISOString() };
}
