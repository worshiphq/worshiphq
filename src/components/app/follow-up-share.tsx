"use client";

import { useState } from "react";
import { Printer, Forward, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { MultiPicker } from "@/components/app/multi-picker";
import { useFeedback } from "@/components/ui/feedback";
import { sendFollowUpToTeam } from "@/app/actions/follow-ups";

/** Print one follow-up's report, or send it to the pastor (or anyone on the team) by email, and by text if wanted. */
export function FollowUpShare({ followUpId, users, me, canSend }: { followUpId: string; users: { id: string; name: string }[]; me: string; canSend: boolean }) {
  const { toast } = useFeedback();
  const [open, setOpen] = useState(false);
  const [ids, setIds] = useState<string[]>([]);
  const [message, setMessage] = useState("");
  const [text, setText] = useState(false);
  const [busy, setBusy] = useState(false);

  async function send() {
    setBusy(true);
    const r = await sendFollowUpToTeam({ followUpId, userIds: ids, message, text }).catch(() => ({ ok: false as const, error: "Something went wrong. Please try again." }));
    setBusy(false);
    if (!r.ok) { toast(r.error, "error"); return; }
    toast(`Report sent to ${r.names}.`, "success");
    setOpen(false); setIds([]); setMessage(""); setText(false);
  }

  return (
    <div className="mt-3">
      <div className="flex flex-wrap gap-2">
        <a href={`/print/follow-up/${followUpId}`} target="_blank" rel="noopener noreferrer"
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line px-2.5 text-xs font-medium text-ink-muted hover:bg-surface-2 hover:text-ink">
          <Printer className="size-3.5" /> Print report
        </a>
        {canSend && (
          <button type="button" onClick={() => setOpen((v) => !v)}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line px-2.5 text-xs font-medium text-ink-muted hover:bg-surface-2 hover:text-ink">
            <Forward className="size-3.5" /> Send to pastor
          </button>
        )}
      </div>
      {open && (
        <div className="mt-2 space-y-2 rounded-xl border border-line bg-surface-2/40 p-3">
          <div className="text-xs font-medium text-ink-muted">Who should read this report? They get it by email, with a button to open or print it.</div>
          <MultiPicker options={users.filter((u) => u.id !== me).map((u) => ({ value: u.id, label: u.name }))} defaultValue={ids} onChange={setIds} placeholder="Search your team…" />
          <textarea value={message} onChange={(e) => setMessage(e.target.value)} rows={2} maxLength={1000} placeholder="Add a note for them (optional)"
            className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm placeholder:text-ink-faint focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/25" />
          <label className="flex items-center gap-2 text-xs text-ink-muted">
            <input type="checkbox" checked={text} onChange={(e) => setText(e.target.checked)} className="size-4 accent-primary" />
            Also text them to say it is waiting (uses 1 SMS credit each)
          </label>
          <div className="flex gap-2">
            <Button size="sm" disabled={busy || ids.length === 0} onClick={send}>
              {busy ? <><Loader2 className="size-3.5 animate-spin" /> Sending…</> : "Send report"}
            </Button>
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => setOpen(false)}>Cancel</Button>
          </div>
        </div>
      )}
    </div>
  );
}
