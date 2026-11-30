"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, RotateCcw } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useFeedback } from "@/components/ui/feedback";
import { nav } from "@/config/nav";
import { saveNames } from "@/app/actions/church-labels";

const MAX = 30;

export function NamesEditor({ initial, canWrite }: { initial: { nav: Record<string, string>; away: string | null }; canWrite: boolean }) {
  const router = useRouter();
  const { toast } = useFeedback();
  const [names, setNames] = useState<Record<string, string>>(initial.nav);
  const [away, setAway] = useState(initial.away ?? "");
  const [busy, setBusy] = useState(false);
  const dirty = JSON.stringify(names) !== JSON.stringify(initial.nav) || away !== (initial.away ?? "");

  async function save(next = names, nextAway = away) {
    setBusy(true);
    const r = await saveNames({ nav: next, away: nextAway }).catch(() => ({ ok: false as const }));
    setBusy(false);
    if (!r.ok) { toast("Could not save. Please try again.", "error"); return; }
    toast(r.changed ? "Saved. Your menu now uses your names." : "Back to the standard names.", "success");
    router.refresh();
  }

  return (
    <div className="space-y-4">
      <Card className="p-5">
        <h3 className="font-display text-lg font-semibold">Members who have stopped coming</h3>
        <p className="mt-1 text-sm text-ink-muted">WorshipHQ calls them &ldquo;Away&rdquo;. Use your church&rsquo;s word instead, for example Absent, Missing or Not seen.</p>
        <Input className="mt-3 max-w-xs" value={away} maxLength={20} placeholder="Away" disabled={!canWrite} onChange={(e) => setAway(e.target.value)} />
        <p className="mt-2 text-xs text-ink-faint">The texts that go to members and leaders have their own wording, under Settings, Messages.</p>
      </Card>

      <Card className="p-5">
        <h3 className="font-display text-lg font-semibold">Menu names</h3>
        <p className="mt-1 text-sm text-ink-muted">Leave a box empty to keep the standard name. The page title follows the new name too.</p>
        <div className="mt-4 space-y-5">
          {nav.map((section, i) => (
            <div key={i}>
              {section.title && <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-ink-faint">{section.title}</div>}
              <div className="grid gap-2 sm:grid-cols-2">
                {section.items.map((item) => (
                  <label key={item.href} className="flex items-center gap-2 rounded-xl border border-line px-3 py-2">
                    <item.icon className="size-4 shrink-0 text-ink-faint" />
                    <input
                      value={names[item.href] ?? ""}
                      maxLength={MAX}
                      disabled={!canWrite}
                      placeholder={item.label}
                      aria-label={`Name for ${item.label}`}
                      onChange={(e) => setNames((n) => { const c = { ...n }; if (e.target.value) c[item.href] = e.target.value; else delete c[item.href]; return c; })}
                      className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-ink-faint"
                    />
                  </label>
                ))}
              </div>
            </div>
          ))}
        </div>
      </Card>

      {canWrite && (
        <div className="flex flex-wrap gap-2">
          <Button disabled={busy || !dirty} onClick={() => save()}>
            {busy ? <><Loader2 className="size-4 animate-spin" /> Saving…</> : "Save names"}
          </Button>
          <Button variant="secondary" disabled={busy || (Object.keys(initial.nav).length === 0 && !initial.away)}
            onClick={() => { if (confirm("Go back to the standard names for everything?")) { setNames({}); setAway(""); void save({}, ""); } }}>
            <RotateCcw className="size-4" /> Use the standard names
          </Button>
        </div>
      )}
    </div>
  );
}
