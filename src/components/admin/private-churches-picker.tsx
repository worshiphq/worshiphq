"use client";

import { useState } from "react";
import { Check, EyeOff, Loader2, Search } from "lucide-react";

export type PickChurch = { id: string; name: string };

/** Owner only: tick the churches one admin should not see. Saved by church id, so renaming a church changes nothing. */
export function PrivateChurchesPicker({ name, churches, initial, saving, disabled, onSave }: {
  name: string; churches: PickChurch[]; initial: string[]; saving: boolean; disabled: boolean; onSave: (ids: string[]) => void;
}) {
  const [picked, setPicked] = useState(() => new Set(initial));
  const [q, setQ] = useState("");
  const needle = q.trim().toLowerCase();
  // Ticked ones first, so what is hidden now is always in view.
  const shown = churches
    .filter((c) => !needle || c.name.toLowerCase().includes(needle) || c.id === q.trim())
    .sort((a, b) => Number(initial.includes(b.id)) - Number(initial.includes(a.id)) || a.name.localeCompare(b.name));
  const changed = picked.size !== initial.length || initial.some((id) => !picked.has(id));

  return (
    <div className="w-full rounded-xl border border-white/10 bg-white/[0.02] p-4">
      <p className="text-sm text-slate-300">Tick a church to keep it off {name}&apos;s screens: its name, records, payments, receipts, renewals and messages.</p>
      <p className="mt-1 text-xs text-slate-500">{name}&apos;s totals leave these churches out and say &ldquo;churches listed here&rdquo;. Nothing changes for the church itself, or for you.</p>
      <div className="relative mt-3">
        <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-500" />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by name or church ID" aria-label="Search churches"
          className="w-full rounded-lg border border-white/10 bg-white/5 py-2 pl-9 pr-3 text-sm text-slate-100 placeholder:text-slate-500 focus:border-teal-500/60 focus:outline-none" />
      </div>
      <div className="mt-2 max-h-64 overflow-y-auto rounded-lg border border-white/10">
        {shown.length === 0 && <p className="p-3 text-sm text-slate-500">No church matches.</p>}
        {shown.map((c) => (
          <label key={c.id} className="flex cursor-pointer items-center gap-3 border-b border-white/5 px-3 py-2 last:border-0 hover:bg-white/5">
            <input type="checkbox" className="size-4 accent-teal-500" checked={picked.has(c.id)}
              onChange={(e) => setPicked((s) => { const n = new Set(s); if (e.target.checked) n.add(c.id); else n.delete(c.id); return n; })} />
            <span className="min-w-0 flex-1 truncate text-sm text-slate-200">{c.name}</span>
            <span className="hidden font-mono text-[11px] text-slate-600 sm:inline">{c.id}</span>
          </label>
        ))}
      </div>
      <div className="mt-3 flex items-center gap-3">
        <button type="button" disabled={disabled || !changed} onClick={() => onSave([...picked])}
          className="inline-flex items-center gap-1.5 rounded-lg bg-teal-500 px-3 py-1.5 text-xs font-medium text-slate-950 hover:bg-teal-400 disabled:opacity-50">
          {saving ? <><Loader2 className="size-3.5 animate-spin" /> Saving…</> : <><Check className="size-3.5" /> Save</>}
        </button>
        <span className="inline-flex items-center gap-1.5 text-xs text-slate-500"><EyeOff className="size-3.5" /> {picked.size} hidden</span>
      </div>
    </div>
  );
}
