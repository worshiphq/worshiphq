import type { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { hubtelConfig } from "@/lib/billing/collection-provider";
import { isHubtelCallbackSuccess, readHubtelCallback, checkHubtelStatus } from "@/lib/integrations/hubtel-pay";
import { fromHubtel, fulfilIntent, noteHubtel } from "@/lib/billing/hubtel-reconcile";

// Webhooks must never be cached and always run on the server.
export const dynamic = "force-dynamic";

/**
 * Hubtel Online Checkout callback. Hubtel's rules (developers.hubtel.com, Webhooks): callbacks are unsigned, so accept
 * them only from Hubtel's published address, keep a record of each, match it to a payment we started, and confirm the
 * status and amount with Hubtel before giving anything. Late and repeated callbacks are safe: value is given once.
 */
export async function POST(request: NextRequest) {
  const { ok: trusted, ip } = fromHubtel(request.headers);
  if (!trusted) {
    console.warn(`[Hubtel webhook] rejected callback from ${ip ?? "unknown IP"}`);
    return new Response("Forbidden", { status: 403 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return new Response("Bad payload", { status: 400 });
  }

  const { clientReference, amountGhs, checkoutId } = readHubtelCallback(body);
  if (!clientReference) return Response.json({ received: true, ignored: "no reference" });
  const intent = await db.paymentIntent.findUnique({ where: { clientReference } });
  // Never create anything for a payment we did not start.
  if (!intent) return Response.json({ received: true, ignored: "unknown reference" });

  const success = isHubtelCallbackSuccess(body);
  await noteHubtel(clientReference, "callback", `${success ? "success" : "not success"}${amountGhs != null ? ` GHS ${amountGhs}` : ""} from ${ip ?? "?"}: ${JSON.stringify(body).slice(0, 200)}`);
  if (checkoutId && !intent.checkoutId) await db.paymentIntent.update({ where: { clientReference }, data: { checkoutId } }).catch(() => {});
  if (intent.status === "paid") return Response.json({ received: true, ignored: "already paid" });

  if (!success) {
    // A decline is recorded, but a later "paid" (from another callback or a status check) still wins.
    if (intent.status === "pending") await db.paymentIntent.update({ where: { clientReference }, data: { status: "failed" } }).catch(() => {});
    return Response.json({ received: true, status: "failed" });
  }

  // Confirm with Hubtel before giving value. If the status check cannot be reached (no allowlisted IP yet), the
  // callback from Hubtel's own address is trusted, and the amount is still checked.
  const cfg = hubtelConfig();
  // Only with a fixed IP: without one Hubtel refuses or lets the request hang, which would hold up this callback.
  const check = cfg?.proxyUrl ? await checkHubtelStatus({ ...cfg, timeoutMs: 8_000 }, clientReference) : null;
  if (check?.ok && check.status !== "Paid") {
    await noteHubtel(clientReference, "note", `Callback said success but Hubtel's status says ${check.status}: left open, checked again later`);
    return Response.json({ received: true, status: "unconfirmed" });
  }
  const r = await fulfilIntent(intent, check?.ok ? (check.amountGhs ?? amountGhs) : amountGhs, check?.ok ? "callback, confirmed by status check" : "callback");
  // 500 makes Hubtel try again; giving value is idempotent, so a retry is safe.
  if (!r.ok) {
    console.error(`[Hubtel webhook] could not give value for ${clientReference}: ${r.error}`);
    return new Response("Processing error", { status: 500 });
  }
  return Response.json({ received: true, status: r.status, kind: intent.kind });
}
