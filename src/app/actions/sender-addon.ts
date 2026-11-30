"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { requireSession, assertCanWrite, requireSuperAdmin } from "@/lib/auth";
import { logAdminAction } from "@/lib/admin-audit";
import { SENDER_ADDON_GHS } from "@/config/sender-id";
import { senderAddonStatus, setSenderAddonApproved, forgetSenderIdInUse } from "@/lib/billing/sender-addon";
import { initializePayment, newPaymentReference, SETTLEMENT_CURRENCY } from "@/lib/integrations/paystack";

const longDate = (d: Date) => d.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });

/**
 * SuperAdmin: allow (or stop) the Sender ID add-on for one church. Allowing it on Starter means the church is moving
 * to Pro. The Main Admin is emailed what it costs and what to do next.
 */
export async function setSenderAddon(churchId: string, approved: boolean): Promise<{ ok: true; note: string } | { ok: false; error: string }> {
  const sa = await requireSuperAdmin();
  await logAdminAction("setSenderAddon", { churchId, approved });
  const church = await db.church.findUnique({ where: { id: churchId }, select: { name: true } });
  if (!church) return { ok: false, error: "Church not found." };
  await setSenderAddonApproved(churchId, approved, sa.email);
  forgetSenderIdInUse(churchId);
  const s = await senderAddonStatus(churchId);

  const { logBillingEvent } = await import("@/lib/billing/events");
  await logBillingEvent(churchId, { kind: "sender_addon_approved", title: approved ? "Sender ID add-on allowed" : "Sender ID add-on turned off", detail: `By ${sa.name || sa.email}` });

  let note = approved ? "Allowed." : "Turned off.";
  if (approved) {
    const lines =
      s.reason === "max" ? ["Your Max plan already includes your own sender name, so there is nothing extra to pay."]
      : s.reason === "starter-approved" ? [
          `We have approved your church's own SMS sender name as an add-on. It comes with the Pro plan, at GHS ${SENDER_ADDON_GHS} a month on top of Pro.`,
          "To start, go to Settings, Billing and move to Pro. The add-on is included in that payment.",
        ]
      : s.due ? [
          `We have approved your church's own SMS sender name as an add-on to your Pro plan, at GHS ${SENDER_ADDON_GHS} a month.`,
          `Your plan is already paid until ${longDate(new Date(s.due.until))}, so GHS ${s.due.ghs} covers the add-on until then. Go to Settings, Billing and press "Pay for Sender ID".`,
          "After that, it is added to your plan payment each time you renew.",
        ]
      : [
          `We have approved your church's own SMS sender name as an add-on to your Pro plan, at GHS ${SENDER_ADDON_GHS} a month.`,
          "It is added to your next Pro payment in Settings, Billing.",
        ];
    note = s.reason === "max" ? "Allowed (Max already includes it)." : s.reason === "starter-approved" ? "Allowed. Their next payment is Pro plus the add-on." : s.due ? `Allowed. They owe GHS ${s.due.ghs} for the time already paid; they pay it in Settings, Billing.` : "Allowed. It is added to their next Pro payment.";
    try {
      const owners = await db.user.findMany({ where: { churchId, role: "Owner" }, select: { email: true } });
      const to = owners.map((o) => o.email).filter((e): e is string => !!e);
      if (to.length) {
        const { sendEmail } = await import("@/lib/integrations/email");
        const { textToHtml } = await import("@/lib/html");
        const html = [`Hello ${church.name},`, ...lines, "Once it is paid, request your sender name in Settings, SMS Settings. Every network has to approve it, which can take a couple of weeks.", "God Bless You!", "WorshipHQ"]
          .map((l) => `<p>${textToHtml(l)}</p>`).join("");
        const r = await sendEmail({ to, subject: "Your own SMS sender name is approved", html, log: { churchId, name: "Sender ID add-on" } });
        note += r.ok ? ` Emailed ${to.join(", ")}.` : " The email to the church did NOT go; tell them another way.";
      } else note += " No Main Admin email on file; tell them another way.";
    } catch {
      note += " The email to the church did NOT go; tell them another way.";
    }
  }
  revalidatePath("/admin");
  return { ok: true, note };
}

/** Settings, Billing: pay the add-on for the time already paid for on the plan. */
export async function startSenderAddonPayment() {
  const session = await requireSession();
  assertCanWrite(session);
  if (session.role !== "Owner") return { error: "Only the Main Admin can make payments." };
  if (session.impersonating) return { error: "Support sessions can't make payments." };
  const s = await senderAddonStatus(session.churchId);
  if (!s.due) return { error: s.allowed ? "The Sender ID add-on is already paid." : "There is nothing to pay for the Sender ID add-on right now." };

  const reference = newPaymentReference();
  const appUrl = env.NEXT_PUBLIC_APP_URL.replace(/\/$/, "");
  const returnUrl = `${appUrl}/app/settings?tab=billing&addon=${reference}`;
  const init = await initializePayment({
    email: session.email || `billing+${session.churchId}@worshiphq.org`,
    amount: s.due.ghs,
    currency: SETTLEMENT_CURRENCY,
    reference,
    callbackUrl: returnUrl,
    stubReturnUrl: returnUrl,
    metadata: { kind: "sender_addon", churchId: session.churchId, until: s.due.until, months: s.due.months },
  });
  if (!init.ok) return { error: init.error ?? "Could not start the payment. Please try again." };
  return { ok: true as const, payment: init, amount: s.due.ghs };
}

/** Back from the payment (or the popup closed on success): confirm with Paystack and switch the name on. */
export async function verifySenderAddonPayment(reference: string) {
  const session = await requireSession();
  if (!reference || !/^[A-Za-z0-9_.=-]{6,100}$/.test(reference)) return { error: "Invalid payment reference." };
  if (!env.PAYSTACK_SECRET_KEY) {
    // Test mode: no money moves, so the stub return counts as paid, the same as plan payments in test mode.
    if (process.env.NODE_ENV === "production") return { error: "Payments are not configured." };
    const s = await senderAddonStatus(session.churchId);
    if (!s.due) return { ok: true as const };
    const { activateSenderAddonPayment } = await import("@/lib/billing/sender-addon-pay");
    const { sealMetadata } = await import("@/lib/billing/checkout-seal");
    const meta = sealMetadata(reference, s.due.ghs * 100, SETTLEMENT_CURRENCY, { kind: "sender_addon", churchId: session.churchId, until: s.due.until, months: s.due.months });
    const r = await activateSenderAddonPayment({ reference, amount: s.due.ghs * 100, currency: SETTLEMENT_CURRENCY, status: "success", metadata: meta }, session.churchId);
    revalidatePath("/app/settings");
    return r.ok ? { ok: true as const } : { error: r.error };
  }
  let txn;
  try {
    const res = await fetch(`https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`, { headers: { authorization: `Bearer ${env.PAYSTACK_SECRET_KEY}` } });
    txn = (await res.json())?.data;
  } catch {
    return { error: "Could not check the payment. Please refresh the page." };
  }
  if (!txn || txn.status !== "success") return { error: "Payment not confirmed yet. Please wait a moment and refresh." };
  const { activateSenderAddonPayment } = await import("@/lib/billing/sender-addon-pay");
  const r = await activateSenderAddonPayment(txn, session.churchId);
  revalidatePath("/app/settings");
  return r.ok ? { ok: true as const } : { error: r.error };
}
