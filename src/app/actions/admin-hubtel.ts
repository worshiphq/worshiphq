"use server";

import { db } from "@/lib/db";
import { env, features } from "@/lib/env";
import { requireSuperAdmin } from "@/lib/auth";
import { logAdminAction } from "@/lib/admin-audit";
import { hubtelConfig } from "@/lib/billing/collection-provider";
import { checkHubtelStatus, hubtelOutboundIp } from "@/lib/integrations/hubtel-pay";
import { reconcileIntent } from "@/lib/billing/hubtel-reconcile";

export type HubtelSetup = {
  keys: boolean;
  proxy: boolean;
  outboundIp: string | null;
  /** Can we reach Hubtel's status check (the mandatory one)? */
  statusCheck: "allowlisted" | "blocked" | "no-keys";
  statusNote: string;
  callbackUrl: string;
  callbackIps: string[];
};

/** Tests what Hubtel needs before going live: keys, a fixed IP, and a status check that answers. Reads only. */
export async function checkHubtelSetup(): Promise<HubtelSetup> {
  await requireSuperAdmin();
  const cfg = hubtelConfig();
  const base = {
    keys: features.hubtelPay, proxy: !!env.HUBTEL_PROXY_URL,
    callbackUrl: `${env.NEXT_PUBLIC_APP_URL.replace(/\/$/, "")}/api/webhooks/hubtel`,
    callbackIps: (env.HUBTEL_CALLBACK_IP ?? "").split(",").map((s) => s.trim()).filter(Boolean),
  };
  if (!cfg) return { ...base, outboundIp: null, statusCheck: "no-keys", statusNote: "Add HUBTEL_POS_API_ID, HUBTEL_POS_API_KEY and HUBTEL_MERCHANT_ACCOUNT where the site runs." };
  const [ip, check] = await Promise.all([hubtelOutboundIp(cfg), checkHubtelStatus(cfg, `whq-setup-test-${Date.now()}`)]);
  // A made-up reference cannot be Paid; any real answer from Hubtel (even "not found") means we are allowed in.
  const blocked = !!check.ipBlocked || /too long|could not reach/i.test(check.error ?? "");
  return {
    ...base, outboundIp: ip,
    statusCheck: blocked ? "blocked" : "allowlisted",
    statusNote: blocked ? (check.error ?? "Hubtel did not answer") : check.ok ? `Hubtel answered (${check.status})` : `Hubtel answered: ${check.error}`,
  };
}

/** Ask Hubtel about one payment now, and act on the answer (give it once if Paid). */
export async function checkHubtelPaymentNow(clientReference: string): Promise<{ ok: boolean; status?: string; error?: string }> {
  await requireSuperAdmin();
  await logAdminAction("checkHubtelPaymentNow", { clientReference });
  const intent = await db.paymentIntent.findUnique({ where: { clientReference } });
  if (!intent || intent.provider !== "hubtel") return { ok: false, error: "Payment not found." };
  const r = await reconcileIntent(intent, true);
  if (r.check && !r.check.ok) return { ok: false, status: r.status, error: r.check.ipBlocked ? "Hubtel refused: this server's IP is not allowlisted yet." : (r.check.error ?? "Hubtel did not answer.") };
  return { ok: true, status: r.status };
}
