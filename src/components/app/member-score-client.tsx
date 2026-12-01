"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Award, Loader2, NotebookPen, Search, SlidersHorizontal, Trash2 } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input, Label, Textarea } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { MemberAvatar } from "@/components/ui/member-avatar";
import { useFeedback } from "@/components/ui/feedback";
import { addMemberNote, deleteMemberNote, listMemberNotes, saveScoreSettings, type MemberNoteRow } from "@/app/actions/member-score";
import { BANDS, NOTE_KINDS, PERIODS, type Band, type ScorePart, type ScoreRow, type ScoreSettings } from "@/lib/member-score-shared";
import { cn } from "@/lib/utils";

type Props = {
  rows: ScoreRow[];
  total: number;
  all: number;
  counts: Record<Band, number>;
  page: number;
  pages: number;
  months: number;
  query: { q: string; band: string; sort: string };
  settings: ScoreSettings;
  used: ScorePart[];
  parts: { key: ScorePart; label: string; hint: string }[];
  canNote: boolean;
  canSettings: boolean;
};

const select = "h-10 rounded-xl border border-line bg-surface px-3 text-sm text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/50";

export function MemberScoreClient(p: Props) {
  const router = useRouter();
  const [navigating, startNav] = useTransition();
  const [q, setQ] = useState(p.query.q);
  const [noteFor, setNoteFor] = useState<ScoreRow | null>(null);
  const [showSettings, setShowSettings] = useState(false);

  const go = (patch: Record<string, string | number | null>) => {
    const sp = new URLSearchParams();
    const cur: Record<string, string | number | null> = { months: p.months === 3 ? null : p.months, q: p.query.q || null, band: p.query.band || null, sort: p.query.sort || null, page: null, ...patch };
    for (const [k, v] of Object.entries(cur)) if (v !== null && v !== "") sp.set(k, String(v));
    const s = sp.toString();
    startNav(() => router.push(s ? `/app/member-score?${s}` : "/app/member-score"));
  };

  return (
    <div className="space-y-5">
      <div className="grid gap-3 sm:grid-cols-3">
        {(Object.keys(BANDS) as Band[]).map((b) => (
          <button key={b} type="button" onClick={() => go({ band: p.query.band === b ? null : b })}
            className={cn("rounded-2xl border p-4 text-left transition-colors", p.query.band === b ? "border-primary/60 bg-primary/10" : "border-line bg-surface hover:bg-surface-2")}>
            <div className="font-display text-3xl font-bold text-ink">{p.counts[b]}</div>
            <div className="mt-1 text-sm font-semibold text-ink">{BANDS[b].label}</div>
            <div className="text-xs text-ink-muted">Score {BANDS[b].hint.toLowerCase()}</div>
          </button>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <form className="flex min-w-56 flex-1 gap-2" onSubmit={(e) => { e.preventDefault(); go({ q: q.trim() || null }); }}>
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-faint" aria-hidden />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by name or member ID" className="pl-9" aria-label="Search members" />
          </div>
          <Button type="submit" variant="secondary" size="md">Search</Button>
        </form>
        <select aria-label="Period" className={select} value={p.months} onChange={(e) => go({ months: Number(e.target.value) === 3 ? null : Number(e.target.value) })}>
          {PERIODS.map((m) => <option key={m} value={m}>Last {m} months</option>)}
        </select>
        <select aria-label="Sort" className={select} value={p.query.sort} onChange={(e) => go({ sort: e.target.value || null })}>
          <option value="">Highest score first</option>
          <option value="low">Lowest score first</option>
          <option value="name">Name A to Z</option>
        </select>
        {p.canSettings && (
          <Button type="button" variant="outline" size="md" onClick={() => setShowSettings(true)}><SlidersHorizontal /> How it is worked out</Button>
        )}
        {navigating && <span className="inline-flex items-center gap-1.5 text-sm text-ink-muted"><Loader2 className="size-4 animate-spin" aria-hidden /> Loading…</span>}
      </div>

      <p className="text-xs text-ink-muted">
        Counting: {p.parts.filter((x) => p.used.includes(x.key)).map((x) => `${x.label} (${p.settings.weights[x.key]})`).join(", ") || "nothing yet"}.
        {p.parts.some((x) => !p.used.includes(x.key) && p.settings.weights[x.key] > 0) && <> Not counted yet, because nothing has been recorded: {p.parts.filter((x) => !p.used.includes(x.key) && p.settings.weights[x.key] > 0).map((x) => x.label.toLowerCase()).join(", ")}.</>}
        {" "}Active adult members only. Someone who joined recently is measured from the day they joined.
      </p>

      <Card className="overflow-hidden p-0">
        {p.rows.length === 0 ? (
          <p className="p-8 text-center text-sm text-ink-muted">{p.all === 0 ? "No active adult members yet." : "No members match."}</p>
        ) : (
          <ul className="divide-y divide-line">
            {p.rows.map((r) => (
              <li key={r.personId} className="flex flex-wrap items-center gap-3 px-4 py-3 sm:flex-nowrap">
                <MemberAvatar name={r.name} photoUrl={r.photoUrl} size="sm" />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="truncate font-semibold text-ink">{r.name}</span>
                    {r.memberId && <span className="text-xs text-ink-faint">{r.memberId}</span>}
                    <span className={cn("rounded-full px-2 py-0.5 text-[11px] font-semibold", BANDS[r.band].cls)}>{BANDS[r.band].label}</span>
                  </div>
                  <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-ink-muted">
                    {p.used.includes("attendance") && <span>Came {r.attended} of {r.held}</span>}
                    {p.used.includes("punctuality") && <span>{r.early === null ? "No timed check-ins" : `Early ${r.early}% of ${r.timed}`}</span>}
                    {p.used.includes("tithe") && <span>Tithe {r.titheMonths} of {r.months} months</span>}
                    {p.used.includes("thanksgiving") && <span>Thanksgiving and offerings {r.giftMonths} of {r.months} months</span>}
                    {p.used.includes("notes") && <span>Notes {r.notePoints} pts</span>}
                  </div>
                </div>
                <div className="flex w-full items-center gap-3 sm:w-auto">
                  <div className="h-2 flex-1 overflow-hidden rounded-full bg-surface-2 sm:w-28 sm:flex-none" aria-hidden>
                    <div className={cn("h-full rounded-full", r.band === "faithful" ? "bg-success" : r.band === "steady" ? "bg-info" : "bg-warning")} style={{ width: `${r.score}%` }} />
                  </div>
                  <span className="w-10 text-right font-display text-xl font-bold text-ink" aria-label={`Score ${r.score} out of 100`}>{r.score}</span>
                  <Button type="button" variant="ghost" size="sm" onClick={() => setNoteFor(r)} aria-label={`Notes for ${r.name}`}>
                    <NotebookPen /> <span className="hidden sm:inline">Notes</span>
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {p.pages > 1 && (
        <div className="flex items-center justify-between text-sm text-ink-muted">
          <span>{p.total} members · page {p.page} of {p.pages}</span>
          <div className="flex gap-2">
            <Button type="button" variant="outline" size="sm" disabled={p.page <= 1 || navigating} onClick={() => go({ page: p.page - 1 })}>Previous</Button>
            <Button type="button" variant="outline" size="sm" disabled={p.page >= p.pages || navigating} onClick={() => go({ page: p.page + 1 })}>Next</Button>
          </div>
        </div>
      )}

      {noteFor && <NotesModal row={noteFor} canNote={p.canNote} onClose={() => setNoteFor(null)} />}
      {showSettings && <SettingsModal settings={p.settings} parts={p.parts} onClose={() => setShowSettings(false)} />}
    </div>
  );
}

function NotesModal({ row, canNote, onClose }: { row: ScoreRow; canNote: boolean; onClose: () => void }) {
  const router = useRouter();
  const { toast } = useFeedback();
  const [notes, setNotes] = useState<MemberNoteRow[] | null>(null);
  const [kind, setKind] = useState<string>("serving");
  const [text, setText] = useState("");
  const [points, setPoints] = useState(2);
  const [saving, startSave] = useTransition();
  const [removing, setRemoving] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    listMemberNotes(row.personId).then((n) => { if (live) setNotes(n); }).catch(() => { if (live) setNotes([]); });
    return () => { live = false; };
  }, [row.personId]);

  const save = () => startSave(async () => {
    const r = await addMemberNote({ personId: row.personId, kind, text, points });
    if (!r.ok) { toast(r.error, "error"); return; }
    toast(r.message ?? "Saved", "success");
    setText("");
    setNotes(await listMemberNotes(row.personId).catch(() => notes));
    router.refresh();
  });
  const remove = async (id: string) => {
    if (!confirm("Remove this note? Its points come off the score.")) return;
    setRemoving(id);
    const r = await deleteMemberNote(id);
    setRemoving(null);
    if (!r.ok) { toast(r.error, "error"); return; }
    setNotes((n) => (n ?? []).filter((x) => x.id !== id));
    router.refresh();
  };

  return (
    <Modal open onClose={onClose} title={`${row.name}: appreciation notes`}>
      <p className="-mt-2 mb-4 text-sm text-ink-muted">Write down the good things they do: serving, helping someone, faithfulness. Each note adds 1 to 5 points to their score for the period.</p>
      {canNote && (
        <div className="space-y-3 rounded-xl border border-line bg-surface-2 p-3">
          <div className="grid grid-cols-2 gap-2">
            <div>
              <Label htmlFor="mn-kind">What for</Label>
              <select id="mn-kind" className={`${select} w-full`} value={kind} onChange={(e) => setKind(e.target.value)}>
                {NOTE_KINDS.map((k) => <option key={k.key} value={k.key}>{k.label}</option>)}
              </select>
            </div>
            <div>
              <Label htmlFor="mn-points">Points</Label>
              <select id="mn-points" className={`${select} w-full`} value={points} onChange={(e) => setPoints(Number(e.target.value))}>
                {[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n} {n === 1 ? "point" : "points"}</option>)}
              </select>
            </div>
          </div>
          <div>
            <Label htmlFor="mn-text">What they did</Label>
            <Textarea id="mn-text" rows={3} value={text} onChange={(e) => setText(e.target.value)} placeholder="Stayed after service to clean the auditorium" maxLength={500} />
          </div>
          <Button type="button" size="sm" disabled={saving || !text.trim()} onClick={save}>
            {saving ? <><Loader2 className="animate-spin" /> Saving…</> : <><Award /> Add note</>}
          </Button>
        </div>
      )}
      <div className="mt-4">
        {notes === null ? (
          <p className="flex items-center gap-2 text-sm text-ink-muted"><Loader2 className="size-4 animate-spin" aria-hidden /> Loading notes…</p>
        ) : notes.length === 0 ? (
          <p className="text-sm text-ink-muted">No notes yet.</p>
        ) : (
          <ul className="space-y-2">
            {notes.map((n) => (
              <li key={n.id} className="flex items-start gap-3 rounded-xl border border-line p-3">
                <div className="min-w-0 flex-1">
                  <p className="text-sm text-ink">{n.text}</p>
                  <p className="mt-1 text-xs text-ink-muted">
                    {NOTE_KINDS.find((k) => k.key === n.kind)?.label ?? "Note"} · {n.points} pt{n.points === 1 ? "" : "s"} · {n.authorName} · {new Date(n.createdAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}
                  </p>
                </div>
                {canNote && (
                  <Button type="button" variant="ghost" size="icon" aria-label="Remove note" disabled={removing === n.id} onClick={() => remove(n.id)}>
                    {removing === n.id ? <Loader2 className="animate-spin" /> : <Trash2 />}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Modal>
  );
}

function SettingsModal({ settings, parts, onClose }: { settings: ScoreSettings; parts: Props["parts"]; onClose: () => void }) {
  const router = useRouter();
  const { toast } = useFeedback();
  const [weights, setWeights] = useState<Record<ScorePart, number>>(settings.weights);
  const [grace, setGrace] = useState(settings.graceMinutes);
  const [saving, startSave] = useTransition();
  const total = Object.values(weights).reduce((a, b) => a + b, 0);

  const save = () => startSave(async () => {
    const r = await saveScoreSettings({ weights, graceMinutes: grace });
    if (!r.ok) { toast(r.error, "error"); return; }
    toast(r.message ?? "Saved", "success");
    router.refresh();
    onClose();
  });

  return (
    <Modal open onClose={onClose} title="How the score is worked out">
      <p className="-mt-2 mb-4 text-sm text-ink-muted">Give each part a weight. A part your church does not record is left out automatically. Total now: {total}.</p>
      <div className="space-y-3">
        {parts.map((x) => (
          <div key={x.key} className="flex items-center gap-3">
            <div className="min-w-0 flex-1">
              <Label htmlFor={`w-${x.key}`}>{x.label}</Label>
              <p className="text-xs text-ink-muted">{x.hint}</p>
            </div>
            <Input id={`w-${x.key}`} type="number" min={0} max={100} className="w-20" value={weights[x.key]}
              onChange={(e) => setWeights((w) => ({ ...w, [x.key]: Math.max(0, Math.min(100, Number(e.target.value) || 0)) }))} />
          </div>
        ))}
        <div className="flex items-center gap-3 border-t border-line pt-3">
          <div className="min-w-0 flex-1">
            <Label htmlFor="w-grace">Grace minutes</Label>
            <p className="text-xs text-ink-muted">Still counts as early if they check in this many minutes after the start time.</p>
          </div>
          <Input id="w-grace" type="number" min={0} max={60} className="w-20" value={grace} onChange={(e) => setGrace(Math.max(0, Math.min(60, Number(e.target.value) || 0)))} />
        </div>
      </div>
      <div className="mt-5 flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
        <Button type="button" disabled={saving || total <= 0} onClick={save}>{saving ? <><Loader2 className="animate-spin" /> Saving…</> : "Save"}</Button>
      </div>
    </Modal>
  );
}
