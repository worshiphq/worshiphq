"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, XCircle, Loader2, RefreshCw, Search } from "lucide-react";
import { checkHubtelSetup, checkHubtelPaymentNow, type HubtelSetup } from "@/app/actions/admin-hubtel";

export type OpenHubtelPayment = { ref: string; church: string; kind: string; amountGhs: number; status: string; createdAt: string; lastEvent: string | null };

const TONE: Record<string, string> = { pending: "text-amber-300", expired: "text-slate-400", failed: "text-rose-300", review: "text-rose-300", paid: "text-emerald-400", refunded: "text-slate-400" };

function Row({ ok, label, detail }: { ok: boolean; label: string; detail: React.ReactNode }) {
  return (
    <li className="flex items-start gap-2 py-1.5">
      {ok ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-400" /> : <XCircle className="mt-0.5 size-4 shrink-0 text-rose-300" />}
      <span><span className="font-medium text-slate-200">{label}</span> <span className="text-slate-400">{detail}</span></span>
    </li>
  );
}

/** Everything Hubtel needs before live payments, tested, and the payments still waiting for a final answer. */
export function HubtelSetupCard({ open }: { open: OpenHubtelPayment[] }) {
  const router = useRouter();
  const [setup, setSetup] = useState<HubtelSetup | null>(null);
  const [testing, setTesting] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<Record<string, string>>({});

  async function test() {
    setTesting(true);
    setSetup(await checkHubtelSetup().catch(() => null));
    setTesting(false);
  }
  async function check(ref: string) {
    setBusy(ref);
    const r: { ok: boolean; status?: string; error?: string } = await checkHubtelPaymentNow(ref).catch(() => ({ ok: false, error: "Something went wrong." }));
    setBusy(null);
    setNote((n) => ({ ...n, [ref]: r.ok ? `Hubtel answered. Now: ${r.status}` : r.error ?? "No answer" }));
    router.refresh();
  }
  return (
    <div className="mb-6 rounded-xl border border-white/10 bg-white/5 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-slate-100">Hubtel: ready for live payments?</h2>
          <p className="mt-1 text-xs text-slate-400">Hubtel requires a fixed allowlisted IP, a reachable callback, and a status check for any payment with no answer after 5 minutes.</p>
        </div>
        <button type="button" onClick={test} disabled={testing} className="inline-flex items-center gap-1.5 rounded-lg bg-teal-500 px-3 py-1.5 text-sm font-medium text-slate-950 hover:bg-teal-400 disabled:opacity-60">
          {testing ? <><Loader2 className="size-4 animate-spin" /> Testing…</> : <><RefreshCw className="size-4" /> Test the setup</>}
        </button>
      </div>
      {setup && (
        <ul className="mt-3 text-sm">
          <Row ok={setup.keys} label="Payment keys" detail={setup.keys ? "set" : "missing: HUBTEL_POS_API_ID, HUBTEL_POS_API_KEY, HUBTEL_MERCHANT_ACCOUNT"} />
          <Row ok={setup.proxy} label="Fixed IP (proxy)" detail={setup.proxy ? "HUBTEL_PROXY_URL is set" : "HUBTEL_PROXY_URL is not set, so requests leave from a changing address"} />
          <Row ok={!!setup.outboundIp} label="The IP Hubtel sees" detail={setup.outboundIp ? <><b className="text-slate-200">{setup.outboundIp}</b>{setup.proxy ? " (give this to your Hubtel Retail Systems Engineer)" : " (changes, do not give this one to Hubtel)"}</> : "could not tell"} />
          <Row ok={setup.statusCheck === "allowlisted"} label="Status check" detail={setup.statusCheck === "allowlisted" ? `reachable. ${setup.statusNote}` : setup.statusCheck === "blocked" ? `blocked: ${setup.statusNote}. Hubtel must allowlist the IP above.` : setup.statusNote} />
          <Row ok={setup.callbackIps.length > 0} label="Callback" detail={<>Hubtel calls <code className="text-slate-300">{setup.callbackUrl}</code>, accepted only from {setup.callbackIps.join(", ") || "any address (not safe)"}</>} />
        </ul>
      )}
      <div className="mt-4">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Hubtel payments still open ({open.length})</h3>
        {open.length === 0 ? <p className="mt-1 text-xs text-slate-500">None. Every Hubtel payment in the last 7 days has a final answer.</p> : (
          <ul className="mt-1 divide-y divide-white/5 text-sm">
            {open.map((p) => (
              <li key={p.ref} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                <span className="min-w-48 flex-1">
                  <span className="text-slate-200">{p.church}</span> <span className="text-slate-500">· {p.kind === "sms_topup" ? "SMS credits" : "Plan"} · GHS {p.amountGhs.toFixed(2)} · {p.createdAt.slice(0, 16).replace("T", " ")}</span>
                  {(note[p.ref] || p.lastEvent) && <span className="block text-xs text-slate-500">{note[p.ref] ?? p.lastEvent}</span>}
                </span>
                <span className={`text-xs font-medium ${TONE[p.status] ?? "text-slate-400"}`}>{p.status}</span>
                <button type="button" onClick={() => check(p.ref)} disabled={busy !== null} className="inline-flex items-center gap-1 rounded-lg border border-white/10 px-2.5 py-1 text-xs text-slate-200 hover:bg-white/10 disabled:opacity-50">
                  {busy === p.ref ? <><Loader2 className="size-3.5 animate-spin" /> Checking…</> : <><Search className="size-3.5" /> Check with Hubtel</>}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
