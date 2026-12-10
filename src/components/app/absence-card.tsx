"use client";

import { roleLabel } from "@/lib/roles";
import { useEffect, useState, useTransition } from "react";
import Link from "@/components/ui/app-link";
import { useRouter } from "next/navigation";
import { UserRoundSearch, Loader2, MessageSquareText, Check, Phone, ClipboardList } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { useFeedback } from "@/components/ui/feedback";
import { saveAbsenceSettings, previewAbsence, emailAwayList } from "@/app/actions/automations";
import { useChurchLabels } from "@/components/app/church-labels";
import { cn } from "@/lib/utils";

export type AbsenceData = {
  on: boolean;
  weeks: number;
  textMember: boolean;
  alertAdmins: boolean;
  maxTexts: number;
  repeatWeeks: number;
  createFollowUp: boolean;
  notifyUserIds: string[];
  team: { id: string; name: string; role: string }[];
  members: { id: string; name: string; phone: string | null; lastSeen: string; weeksAway: number; texted: boolean; textCount: number; alerted: boolean; stale: boolean }[];
};

const WEEK_CHOICES = [1, 2, 3, 4, 6, 8, 12];

/** "We have not seen you in a while": how many weeks, who is told, and who is away right now. */
export function AbsenceCard({ data, canWrite }: { data: AbsenceData; canWrite: boolean }) {
  const router = useRouter();
  const { toast } = useFeedback();
  const [pending, start] = useTransition();
  const [on, setOn] = useState(data.on);
  const [weeks, setWeeks] = useState(data.weeks);
  const [textMember, setTextMember] = useState(data.textMember);
  const [alertAdmins, setAlertAdmins] = useState(data.alertAdmins);
  const [maxTexts, setMaxTexts] = useState(data.maxTexts);
  const [repeatWeeks, setRepeatWeeks] = useState(data.repeatWeeks);
  const [createFollowUp, setCreateFollowUp] = useState(data.createFollowUp);
  const [notifyIds, setNotifyIds] = useState<string[]>(data.notifyUserIds);
  const [showAll, setShowAll] = useState(false);
  const { away, awayLower } = useChurchLabels();
  const [mailing, setMailing] = useState(false);
  const mailList = async () => {
    setMailing(true);
    const r = await emailAwayList().catch(() => ({ ok: false as const, error: "Something went wrong. Please try again." }));
    setMailing(false);
    toast(r.ok ? `The list of ${r.count} was emailed to you.` : r.error, r.ok ? "success" : "error");
  };
  // When switching on (or widening the net), people already away need a decision.
  const [existing, setExisting] = useState<"include" | "skip">("skip");
  const [preview, setPreview] = useState<{ total: number; long: number; withPhone: number } | null>(null);
  const needsChoice = on && (!data.on || weeks < data.weeks);
  useEffect(() => {
    if (!needsChoice) return;
    let live = true;
    void previewAbsence(weeks).then((p) => { if (live) setPreview(p); });
    return () => { live = false; };
  }, [needsChoice, weeks]);

  const dirty = on !== data.on || weeks !== data.weeks || textMember !== data.textMember || alertAdmins !== data.alertAdmins ||
    maxTexts !== data.maxTexts || repeatWeeks !== data.repeatWeeks || createFollowUp !== data.createFollowUp ||
    [...notifyIds].sort().join() !== [...data.notifyUserIds].sort().join();
  const rows = showAll ? data.members : data.members.slice(0, 8);

  const save = () =>
    start(async () => {
      const res = await saveAbsenceSettings({ on, weeks, textMember, alertAdmins, maxTexts, repeatWeeks, createFollowUp, notifyUserIds: notifyIds, existing: needsChoice ? existing : undefined });
      if (res.ok) { toast(on ? (needsChoice && existing === "skip" ? `Saved. The ${res.skipped} already away are left alone; only new absences are looked after.` : "Saved. Away members will be looked after automatically.") : "Saved. This is switched off.", "success"); router.refresh(); }
      else toast(res.error, "error");
    });

  return (
    <Card className="mb-4 p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="grid size-10 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary"><UserRoundSearch className="size-5" /></div>
          <div>
            <h3 className="font-display text-lg font-semibold">We haven&apos;t seen you in a while</h3>
            <p className="mt-0.5 max-w-2xl text-sm text-ink-muted">
              Looks at check-ins. Anyone who has attended before but has not checked in for the weeks you choose is gently texted, your team is told once, and you can have a follow-up opened for them.
              People who have never attended are not counted.
            </p>
          </div>
        </div>
        <label className="flex cursor-pointer items-center gap-2 text-sm font-medium">
          <span className={cn("relative h-6 w-11 rounded-full transition-colors", on ? "bg-primary" : "bg-line")}>
            <span className={cn("absolute top-0.5 size-5 rounded-full bg-white shadow transition-transform", on ? "left-0.5 translate-x-5" : "left-0.5")} />
            <input type="checkbox" checked={on} onChange={(e) => setOn(e.target.checked)} disabled={!canWrite} className="sr-only" />
          </span>
          {on ? "On" : "Off"}
        </label>
      </div>

      <div className="mt-4 grid gap-4 md:grid-cols-[1fr_1fr]">
        <div className="space-y-3 rounded-xl border border-line p-4">
          <label className="block text-sm font-medium text-ink-muted">Count someone as away after</label>
          <select
            value={weeks}
            onChange={(e) => setWeeks(Number(e.target.value))}
            disabled={!canWrite}
            className="h-11 w-full rounded-xl border border-line bg-surface px-3 text-sm"
          >
            {WEEK_CHOICES.map((w) => <option key={w} value={w}>{w === 1 ? "1 week (they missed a Sunday)" : `${w} weeks without checking in`}</option>)}
          </select>
          <label className="flex items-start gap-2.5 text-sm">
            <input type="checkbox" checked={textMember} onChange={(e) => setTextMember(e.target.checked)} disabled={!canWrite} className="mt-0.5 size-4 rounded border-line accent-primary" />
            <span>Text the member<span className="block text-xs text-ink-faint">A kind message. Coming back to church resets it.</span></span>
          </label>
          {textMember && (
            <div className="ml-6 space-y-2 rounded-lg bg-surface-2 p-3 text-xs text-ink-muted">
              <label className="flex flex-wrap items-center gap-2">
                Text at most
                <select value={maxTexts} onChange={(e) => setMaxTexts(Number(e.target.value))} disabled={!canWrite} className="h-8 rounded-lg border border-line bg-surface px-2 text-xs">
                  {[1, 2, 3].map((n) => <option key={n} value={n}>{n === 1 ? "once" : `${n} times`}</option>)}
                </select>
                per absence
              </label>
              {maxTexts > 1 && (
                <label className="flex flex-wrap items-center gap-2">
                  Wait
                  <select value={repeatWeeks} onChange={(e) => setRepeatWeeks(Number(e.target.value))} disabled={!canWrite} className="h-8 rounded-lg border border-line bg-surface px-2 text-xs">
                    {[1, 2, 3, 4].map((n) => <option key={n} value={n}>{n} week{n === 1 ? "" : "s"}</option>)}
                  </select>
                  before texting again
                </label>
              )}
              <p className="text-ink-faint">{maxTexts === 1 ? "They are never texted twice for the same absence." : `After ${maxTexts} texts they are left alone until they attend and then go away again.`}</p>
            </div>
          )}
          <label className="flex items-start gap-2.5 text-sm">
            <input type="checkbox" checked={alertAdmins} onChange={(e) => setAlertAdmins(e.target.checked)} disabled={!canWrite} className="mt-0.5 size-4 rounded border-line accent-primary" />
            <span>Tell my team<span className="block text-xs text-ink-faint">One text and email, once per absence, listing who has not been seen.</span></span>
          </label>
          <label className="flex items-start gap-2.5 text-sm">
            <input type="checkbox" checked={createFollowUp} onChange={(e) => setCreateFollowUp(e.target.checked)} disabled={!canWrite} className="mt-0.5 size-4 rounded border-line accent-primary" />
            <span className="flex-1">Open a follow-up for each person<span className="block text-xs text-ink-faint">Assigned to the team members below, so someone is asked to check on them and report back.</span></span>
          </label>
          {(alertAdmins || createFollowUp) && (
            <div className="ml-6 rounded-lg bg-surface-2 p-3">
              <div className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-ink-muted"><ClipboardList className="size-3.5" /> Who receives this</div>
              <p className="mb-2 text-xs text-ink-faint">{notifyIds.length === 0 ? "Everyone on your team with admin access." : "Only the people ticked below, for example your evangelism head."}</p>
              <div className="max-h-40 space-y-1 overflow-y-auto">
                {data.team.map((u) => (
                  <label key={u.id} className="flex items-center gap-2 text-xs">
                    <input
                      type="checkbox"
                      checked={notifyIds.includes(u.id)}
                      onChange={(e) => setNotifyIds((ids) => (e.target.checked ? [...ids, u.id] : ids.filter((x) => x !== u.id)))}
                      disabled={!canWrite}
                      className="size-3.5 rounded border-line accent-primary"
                    />
                    <span className="font-medium text-ink">{u.name}</span>
                    <span className="text-ink-faint">{roleLabel(u.role)}</span>
                  </label>
                ))}
              </div>
            </div>
          )}
          {needsChoice && preview && preview.total > 0 && (
            <div className="space-y-2 rounded-lg border border-gold/30 bg-gold-soft p-3 text-xs">
              <p className="font-semibold text-gold">{preview.total} {preview.total === 1 ? "person has" : "people have"} already been away for {weeks} week{weeks === 1 ? "" : "s"} or more. What should happen to them?</p>
              <label className="flex items-start gap-2">
                <input type="radio" name="existing" checked={existing === "include"} onChange={() => setExisting("include")} disabled={!canWrite} className="mt-0.5 accent-primary" />
                <span><span className="font-medium text-ink">Look after them too.</span> {textMember ? `${preview.withPhone} will be texted` : "They are included"} at the next check (between 8am and 8pm){createFollowUp ? ", and each gets a follow-up" : ""}.{preview.long > 0 ? ` ${preview.long} who have been away for a very long time are listed but not texted.` : ""}</span>
              </label>
              <label className="flex items-start gap-2">
                <input type="radio" name="existing" checked={existing === "skip"} onChange={() => setExisting("skip")} disabled={!canWrite} className="mt-0.5 accent-primary" />
                <span><span className="font-medium text-ink">Leave them alone.</span> Only people who start missing church from now on are looked after. They stay in the Away right now list.</span>
              </label>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <Button size="sm" onClick={save} disabled={!canWrite || pending || !dirty}>
              {pending ? <><Loader2 className="animate-spin" /> Saving…</> : <><Check /> Save</>}
            </Button>
            <Link href="/app/messages?focus=absent_member">
              <Button size="sm" variant="secondary" type="button"><MessageSquareText /> Edit the messages</Button>
            </Link>
          </div>
        </div>

        <div className="rounded-xl border border-line">
          <div className="flex items-center justify-between border-b border-line px-4 py-3">
            <span className="text-sm font-semibold">{away} right now</span>
            <div className="flex items-center gap-2">
              {data.members.length > 0 && (
                <button type="button" onClick={mailList} disabled={mailing} className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline disabled:opacity-60">
                  {mailing ? <><Loader2 className="size-3 animate-spin" /> Sending…</> : "Email me the full list"}
                </button>
              )}
              <Badge variant={data.members.length ? "gold" : "default"}>{data.members.length}</Badge>
            </div>
          </div>
          {data.members.length === 0 ? (
            <p className="p-4 text-sm text-ink-faint">Nobody has been {awayLower} for {data.weeks} week{data.weeks === 1 ? "" : "s"} or more.</p>
          ) : (
            <>
              <ul className="divide-y divide-line-soft">
                {rows.map((m) => (
                  <li key={m.id} className="flex items-center gap-3 px-4 py-2.5 text-sm">
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-medium">{m.name}</div>
                      <div className="flex flex-wrap items-center gap-x-2 text-xs text-ink-faint">
                        <span>Last here {new Date(m.lastSeen).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}</span>
                        {m.phone && <span className="inline-flex items-center gap-1"><Phone className="size-3" /> {m.phone}</span>}
                      </div>
                    </div>
                    <div className="flex shrink-0 flex-col items-end gap-1">
                      <span className="text-xs font-semibold text-warning">{m.weeksAway} wk {awayLower}</span>
                      <span className="text-[10px] text-ink-faint">
                        {m.stale && !m.texted ? `${away} a long time` : on ? (m.texted || m.alerted ? (m.textCount > 1 ? `Texted ${m.textCount} times` : "Already told") : "Next check") : "Not texted yet"}
                      </span>
                    </div>
                  </li>
                ))}
              </ul>
              {data.members.length > 8 && (
                <button type="button" onClick={() => setShowAll((v) => !v)} className="w-full border-t border-line px-4 py-2.5 text-xs font-medium text-primary hover:bg-surface-2">
                  {showAll ? "Show fewer" : `Show all ${data.members.length}`}
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </Card>
  );
}
