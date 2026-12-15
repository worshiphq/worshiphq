"use client";

import Link from "@/components/ui/app-link";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Bell, BellOff, Laptop, Loader2, Send, Smartphone } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useFeedback } from "@/components/ui/feedback";
import { HomeScreenSteps, UnblockSteps, useAlerts } from "@/components/pwa/alerts";
import { removeAlertDevice, sendTestAlert, setAlertKind } from "@/app/actions/push";

export interface AlertKindRow { key: string; label: string; hint: string; on: boolean }
export interface AlertDeviceRow { id: string; device: string; since: string; here: boolean }

/** My account: alerts on this device, what to hear about, and every device that gets them. */
export function AlertSettings({ ready, kinds, devices }: { ready: boolean; kinds: AlertKindRow[]; devices: AlertDeviceRow[] }) {
  const { state, busy, error, turnOn, turnOff } = useAlerts();
  const { toast } = useFeedback();
  const router = useRouter();
  const [on, setOn] = useState(() => new Set(kinds.filter((k) => k.on).map((k) => k.key)));
  const [saving, setSaving] = useState<string | null>(null);
  const [testing, test] = useTransition();
  const [removing, setRemoving] = useState<string | null>(null);

  if (!ready) return null;

  async function flip(key: string) {
    const next = !on.has(key);
    const put = (v: boolean) => setOn((s) => { const n = new Set(s); if (v) n.add(key); else n.delete(key); return n; });
    setSaving(key);
    put(next);
    try {
      const r = await setAlertKind(key, next);
      if (!r.ok) { put(!next); toast(r.error, "error"); }
    } catch { put(!next); toast("That did not save. Try again.", "error"); } finally { setSaving(null); }
  }
  async function remove(id: string) {
    setRemoving(id);
    try { await removeAlertDevice(id); router.refresh(); } catch { toast("That did not save. Try again.", "error"); } finally { setRemoving(null); }
  }

  return (
    <Card className="p-6" id="alerts">
      <h3 className="flex items-center gap-2 font-display text-lg font-semibold"><Bell className="size-5" /> Alerts</h3>
      <p className="mt-1 text-sm text-ink-muted">A message on your phone or computer when something happens, even when WorshipHQ is closed. Free, no SMS credits used.</p>

      <div className="mt-4 rounded-xl border border-line bg-surface-2 p-4">
        {state === "loading" && <p className="flex items-center gap-2 text-sm text-ink-muted"><Loader2 className="size-4 animate-spin" /> Checking this device…</p>}
        {state === "on" && (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm font-medium text-ink">Alerts are on for this device.</p>
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" variant="secondary" disabled={testing || busy} onClick={() => test(async () => { const r = await sendTestAlert().catch(() => ({ ok: false as const, error: "That did not send. Try again." })); toast(r.ok ? "Sent. It should appear in a moment." : r.error, r.ok ? "success" : "error"); })}>
                {testing ? <><Loader2 className="size-4 animate-spin" /> Sending…</> : <><Send className="size-4" /> Send a test</>}
              </Button>
              <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={async () => { await turnOff(); router.refresh(); }}>{busy ? <><Loader2 className="size-4 animate-spin" /> Turning off…</> : <><BellOff className="size-4" /> Turn off here</>}</Button>
            </div>
          </div>
        )}
        {state === "ask" && (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-ink-muted">Alerts are off on this device.</p>
            <Button type="button" size="sm" disabled={busy} onClick={async () => { if (await turnOn()) router.refresh(); }}>{busy ? <><Loader2 className="size-4 animate-spin" /> Turning on…</> : <><Bell className="size-4" /> Turn on alerts</>}</Button>
          </div>
        )}
        {state === "blocked" && <UnblockSteps />}
        {state === "install" && <><p className="mb-3 text-sm font-medium text-ink">On an iPhone or iPad, add WorshipHQ to your Home Screen first.</p><HomeScreenSteps /></>}
        {state === "none" && <p className="text-sm text-ink-muted">This browser cannot show alerts. Open WorshipHQ in Chrome, Edge, Firefox or Safari.</p>}
        {error && <p role="alert" className="mt-2 text-sm text-danger">{error}</p>}
      </div>

      <h4 className="mt-6 text-sm font-semibold text-ink">Tell me about</h4>
      <ul className="mt-2 divide-y divide-line-soft">
        {kinds.map((k) => (
          <li key={k.key} className="flex items-center justify-between gap-4 py-3">
            <div className="min-w-0"><p className="text-sm font-medium text-ink" id={`ak-${k.key}`}>{k.label}</p><p className="text-xs text-ink-muted">{k.hint}</p></div>
            <span className="flex shrink-0 items-center gap-2">
              {saving === k.key && <Loader2 className="size-4 animate-spin text-ink-faint" aria-label="Saving" />}
              <button type="button" role="switch" aria-checked={on.has(k.key)} aria-labelledby={`ak-${k.key}`} disabled={!!saving} onClick={() => flip(k.key)}
                className={`relative h-6 w-11 rounded-full transition-colors ${on.has(k.key) ? "bg-primary" : "bg-line"}`}>
                <span className={`absolute left-0.5 top-0.5 size-5 rounded-full bg-surface shadow transition-transform ${on.has(k.key) ? "translate-x-5" : ""}`} />
              </button>
            </span>
          </li>
        ))}
      </ul>
      <p className="mt-1 text-xs text-ink-faint">You only hear about parts of WorshipHQ your role can open. Roles are set in <Link href="/app/settings?tab=team" className="underline">Settings, Team</Link>.</p>

      {devices.length > 0 && (
        <>
          <h4 className="mt-6 text-sm font-semibold text-ink">Devices that get your alerts</h4>
          <ul className="mt-2 divide-y divide-line-soft">
            {devices.map((d) => (
              <li key={d.id} className="flex items-center gap-3 py-2.5 text-sm">
                {/phone|iPad|tablet/i.test(d.device) ? <Smartphone className="size-4 text-ink-faint" aria-hidden /> : <Laptop className="size-4 text-ink-faint" aria-hidden />}
                <span className="min-w-0 flex-1"><span className="block truncate text-ink">{d.device}{d.here ? " (this device)" : ""}</span><span className="block text-xs text-ink-faint">Since {d.since}</span></span>
                {!d.here && <Button type="button" size="sm" variant="ghost" disabled={!!removing} onClick={() => remove(d.id)}>{removing === d.id ? <><Loader2 className="size-4 animate-spin" /> Removing…</> : "Remove"}</Button>}
              </li>
            ))}
          </ul>
        </>
      )}
    </Card>
  );
}
