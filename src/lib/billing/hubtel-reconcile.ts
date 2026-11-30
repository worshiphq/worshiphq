import "server-only";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { addCredits } from "@/lib/sms/credits";
import { hubtelConfig } from "@/lib/billing/collection-provider";
import { checkHubtelStatus, type HubtelStatus } from "@/lib/integrations/hubtel-pay";

/**
 * Hubtel payments, done the way Hubtel requires (developers.hubtel.com, Webhooks and Reconciliation):
 *  - a callback is only a hint: before giving anything, ask Hubtel's status check, and match the amount;
 *  - any payment without a final answer after 5 minutes is checked again, on a schedule, and when the payer returns;
 *  - "Unpaid" is never treated as final just because time passed, so a slow MTN, Telecel or AirtelTigo payment that
 *    succeeds late is still honoured; a payment that ends up Paid is fulfilled exactly once.
 * The status check needs a fixed, allowlisted IP (HUBTEL_PROXY_URL). Until that is set, a callback from Hubtel's own
 * address is trusted on its own, as before, but the amount is still checked.
 *
 * Statuses: pending, paid, failed (declined), expired (no answer yet after 3 days, still checked for 7),
 * refunded, review (paid, but the amount or the answers disagree: a person must look).
 */
type Intent = { clientReference: string; kind: string; churchId: string; amountGhs: number; credits: number | null; data: unknown; status: string; createdAt: Date; checkoutId?: string | null };
type Event = { at: string; kind: "callback" | "check" | "fulfil" | "note"; detail: string };
type Hubtel = { events?: Event[]; lastCheckAt?: string };

const MIN = 60_000;
const WINDOW_DAYS = 7;

function hubtelData(intent: { data: unknown }): Hubtel {
  const d = (intent.data && typeof intent.data === "object" ? intent.data : {}) as { hubtel?: Hubtel };
  return d.hubtel ?? {};
}

/** Keeps a short history of every callback and check on the payment itself, for disputes. Never throws. */
export async function noteHubtel(clientReference: string, kind: Event["kind"], detail: string, extra: Partial<Hubtel> = {}) {
  try {
    const row = await db.paymentIntent.findUnique({ where: { clientReference }, select: { data: true } });
    if (!row) return;
    const base = (row.data && typeof row.data === "object" ? row.data : {}) as Record<string, unknown> & { hubtel?: Hubtel };
    const events = [...(base.hubtel?.events ?? []), { at: new Date().toISOString(), kind, detail: detail.slice(0, 300) }].slice(-15);
    await db.paymentIntent.update({ where: { clientReference }, data: { data: { ...base, hubtel: { ...base.hubtel, ...extra, events } } as object } });
  } catch { /* the record of a check must never stop the payment itself */ }
}

async function alertOwner(subject: string, lines: string[]) {
  try {
    const { ownerAlertRecipients } = await import("@/lib/billing/owner-alert");
    const { sendEmail } = await import("@/lib/integrations/email");
    const { textToHtml } = await import("@/lib/html");
    const to = ownerAlertRecipients();
    if (to.length) await sendEmail({ to, subject, html: lines.map((l) => `<p>${textToHtml(l)}</p>`).join("") });
  } catch { /* an alert must never stop a payment */ }
}

/**
 * Give what was paid for, once. `amountGhs` is what Hubtel says was paid; a short payment is held for review instead.
 * Returns ok:false only when giving the value failed and should be tried again.
 */
export async function fulfilIntent(intent: Intent, amountGhs: number | null | undefined, via: string): Promise<{ ok: boolean; status: string; error?: string }> {
  if (intent.status === "paid") return { ok: true, status: "paid" };
  if (amountGhs != null && amountGhs + 0.01 < intent.amountGhs) {
    await db.paymentIntent.updateMany({ where: { clientReference: intent.clientReference, status: { not: "paid" } }, data: { status: "review" } });
    await noteHubtel(intent.clientReference, "note", `Held for review: paid GHS ${amountGhs}, expected GHS ${intent.amountGhs}`);
    await alertOwner(`Hubtel payment needs a look: ${intent.clientReference}`, [
      `Hubtel says GHS ${amountGhs} was paid, but this payment was for GHS ${intent.amountGhs}.`,
      "Nothing was given yet. Check it in SuperAdmin, Payments, and settle it by hand.",
    ]);
    return { ok: true, status: "review" };
  }
  try {
    if (intent.kind === "sms_topup" && intent.credits && intent.credits > 0) {
      await addCredits(intent.churchId, intent.credits, "topup", {
        reference: intent.clientReference, // credited at most once, whoever gets here first
        note: `${intent.credits.toLocaleString()} SMS credits`,
        amountGhs: amountGhs ?? intent.amountGhs,
        source: "hubtel",
      });
    } else if (intent.kind === "plan_upgrade") {
      const { activatePlanFromIntent } = await import("@/lib/billing/activate-plan");
      const res = await activatePlanFromIntent({ clientReference: intent.clientReference, churchId: intent.churchId, amountGhs: intent.amountGhs, data: intent.data });
      if (!res.ok) return { ok: false, status: intent.status, error: res.error };
    }
  } catch (e) {
    return { ok: false, status: intent.status, error: (e as Error).message };
  }
  await db.paymentIntent.updateMany({ where: { clientReference: intent.clientReference, status: { not: "paid" } }, data: { status: "paid", paidAt: new Date() } });
  await noteHubtel(intent.clientReference, "fulfil", `Given (${via})`);
  return { ok: true, status: "paid" };
}

/** Hubtel's status check only answers an allowlisted fixed IP, so it is only tried once a proxy is set (or by hand). */
export const canCheckStatus = () => !!hubtelConfig()?.proxyUrl;

/** Ask Hubtel about one payment and act on the answer. `force` tries even without a proxy (SuperAdmin's button). */
export async function reconcileIntent(intent: Intent, force = false): Promise<{ status: string; check: HubtelStatus | null }> {
  const cfg = hubtelConfig();
  if (!cfg || (!force && !cfg.proxyUrl)) return { status: intent.status, check: null };
  const check = await checkHubtelStatus(cfg, intent.clientReference);
  await noteHubtel(intent.clientReference, "check", check.ok ? `${check.status}${check.amountGhs != null ? ` GHS ${check.amountGhs}` : ""}` : (check.error ?? "no answer"), { lastCheckAt: new Date().toISOString() });
  if (!check.ok) return { status: intent.status, check };
  if (check.status === "Paid") {
    const r = await fulfilIntent(intent, check.amountGhs, "status check");
    return { status: r.status, check };
  }
  if (check.status === "Refunded") {
    const wasGiven = intent.status === "paid"; // read before the update, which may change the same object
    await db.paymentIntent.update({ where: { clientReference: intent.clientReference }, data: { status: "refunded" } });
    if (wasGiven) await alertOwner(`Hubtel payment refunded: ${intent.clientReference}`, ["Hubtel says this payment was refunded after it was given. Decide whether to take back the credits or plan."]);
    return { status: "refunded", check };
  }
  // Unpaid: still waiting, declined or abandoned. Never final on time alone; after 3 days it is shown as expired.
  if (intent.status === "pending" && Date.now() - intent.createdAt.getTime() > 3 * 24 * 60 * MIN) {
    await db.paymentIntent.update({ where: { clientReference: intent.clientReference }, data: { status: "expired" } });
    return { status: "expired", check };
  }
  return { status: intent.status, check };
}

/** How long to wait between checks of one payment: often at first, then less. */
function due(intent: Intent, now: number): boolean {
  const age = now - intent.createdAt.getTime();
  if (age < 5 * MIN) return false; // Hubtel's callback usually arrives within 30 seconds; give it 5 minutes
  const last = Date.parse(hubtelData(intent).lastCheckAt ?? "") || 0;
  const gap = age < 60 * MIN ? 5 * MIN : age < 24 * 60 * MIN ? 30 * MIN : 3 * 60 * MIN;
  return now - last >= gap;
}

/** The scheduled sweep. Cheap when there is nothing open: one indexed query and out. */
export async function reconcileHubtelPayments(opts: { budgetMs?: number } = {}) {
  const started = Date.now();
  const summary = { open: 0, checked: 0, paid: 0, blocked: false };
  // Without an allowlisted IP every check would fail (or hang until it times out), so there is nothing to do.
  if (!canCheckStatus()) return summary;
  const rows = await db.paymentIntent.findMany({
    where: { provider: "hubtel", status: { in: ["pending", "expired", "failed"] }, createdAt: { gte: new Date(started - WINDOW_DAYS * 24 * 60 * MIN) } },
    orderBy: { createdAt: "asc" },
    take: 100,
  });
  summary.open = rows.length;
  for (const intent of rows) {
    if (Date.now() - started > (opts.budgetMs ?? 10_000)) break;
    // A declined payment is only looked at again for a day, in case the network's answer was wrong.
    if (intent.status === "failed" && started - intent.createdAt.getTime() > 24 * 60 * MIN) continue;
    if (!due(intent, started)) continue;
    const r = await reconcileIntent(intent);
    summary.checked++;
    if (r.status === "paid") summary.paid++;
    if (r.check?.ipBlocked) { summary.blocked = true; break; } // not allowlisted: no point asking about the rest
  }
  return summary;
}

/** The payer has come back from Hubtel's page: check that one payment now, so they see the result straight away. */
export async function reconcileReference(clientReference: string, churchId: string) {
  const intent = await db.paymentIntent.findFirst({ where: { clientReference, churchId, provider: "hubtel" } });
  if (!intent || intent.status === "paid") return intent?.status ?? null;
  return (await reconcileIntent(intent)).status;
}

/** Is this request really from Hubtel? On Netlify the connecting address is in a header the caller cannot set. */
export function fromHubtel(headers: Headers): { ok: boolean; ip: string | null } {
  const ip = headers.get("x-nf-client-connection-ip") ?? headers.get("x-real-ip") ?? headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null;
  const allowed = (env.HUBTEL_CALLBACK_IP ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return { ok: allowed.length === 0 || (!!ip && allowed.includes(ip)), ip };
}
