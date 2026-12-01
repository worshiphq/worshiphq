"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "@/components/ui/app-link";
import { CalendarClock, Loader2, Settings2 } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { useFeedback } from "@/components/ui/feedback";
import { saveStaffAlertSettings } from "@/app/actions/staff";
import { inWords } from "@/lib/staff-retirement";
import { fmtDay } from "./ui";

type Item = { staffId: string; name: string; jobTitle: string | null; kind: "retire" | "contract"; date: string; extended: boolean };
type Settings = { retireAge: number; retireNoticeMonths: number; contractNoticeDays: number; on: boolean };

/** Staff page: retirements and contract ends in the next 12 months, and the reminder settings. */
export function StaffComingUp({ items, settings, canEdit, missingDob }: { items: Item[]; settings: Settings; canEdit: boolean; missingDob: number }) {
  const [open, setOpen] = useState(false);
  const [v, setV] = useState(settings);
  const [saving, start] = useTransition();
  const { toast } = useFeedback();
  const router = useRouter();

  const save = () => start(async () => {
    const r = await saveStaffAlertSettings(v);
    if (!r.ok) { toast(r.error, "error"); return; }
    toast(r.message ?? "Saved", "success");
    setOpen(false);
    router.refresh();
  });

  return (
    <Card className="mb-6 p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 font-display text-lg font-semibold"><CalendarClock className="size-5 text-primary" /> Retirements and contracts</h2>
          <p className="mt-1 text-sm text-ink-muted">
            {settings.on
              ? `Retirement at ${settings.retireAge}. Reminders by email once a month from ${settings.retireNoticeMonths} months before a retirement, and from ${settings.contractNoticeDays} days before a contract ends (plus its last week).`
              : "Reminders are switched off."}
          </p>
        </div>
        {canEdit && <Button type="button" variant="outline" size="sm" onClick={() => setOpen((o) => !o)}><Settings2 /> Reminder settings</Button>}
      </div>

      {open && (
        <div className="mt-4 grid gap-3 rounded-xl border border-line bg-surface-2 p-4 sm:grid-cols-4">
          <div><Label htmlFor="sa-age">Retirement age</Label><Input id="sa-age" type="number" min={40} max={90} value={v.retireAge} onChange={(e) => setV({ ...v, retireAge: Number(e.target.value) })} /></div>
          <div><Label htmlFor="sa-months">Remind from (months before)</Label><Input id="sa-months" type="number" min={1} max={24} value={v.retireNoticeMonths} onChange={(e) => setV({ ...v, retireNoticeMonths: Number(e.target.value) })} /></div>
          <div><Label htmlFor="sa-days">Contracts: remind from (days before)</Label><Input id="sa-days" type="number" min={7} max={365} value={v.contractNoticeDays} onChange={(e) => setV({ ...v, contractNoticeDays: Number(e.target.value) })} /></div>
          <label className="flex items-center gap-2 self-end pb-2 text-sm"><input type="checkbox" checked={v.on} onChange={(e) => setV({ ...v, on: e.target.checked })} className="size-4 accent-[var(--color-primary)]" /> Send reminders</label>
          <div className="sm:col-span-4">
            <Button type="button" size="sm" disabled={saving} onClick={save}>{saving ? <><Loader2 className="animate-spin" /> Saving…</> : "Save settings"}</Button>
          </div>
        </div>
      )}

      {items.length === 0 ? (
        <p className="mt-4 text-sm text-ink-muted">Nothing in the next 12 months.</p>
      ) : (
        <ul className="mt-4 divide-y divide-line rounded-xl border border-line">
          {items.map((i) => (
            <li key={`${i.staffId}-${i.kind}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5 text-sm">
              <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${i.kind === "retire" ? "bg-info/15 text-info" : "bg-warning/15 text-warning"}`}>{i.kind === "retire" ? "Retires" : "Contract ends"}</span>
              <Link href={`/app/staff/${i.staffId}`} className="font-semibold text-ink hover:text-primary">{i.name}</Link>
              {i.jobTitle && <span className="text-ink-muted">{i.jobTitle}</span>}
              <span className="ml-auto text-ink-muted">{fmtDay(i.date)} · {inWords(new Date(i.date))}{i.extended ? " · extended" : ""}</span>
            </li>
          ))}
        </ul>
      )}
      {missingDob > 0 && (
        <p className="mt-3 text-xs text-ink-muted">{missingDob} active staff {missingDob === 1 ? "member has" : "members have"} no date of birth, so no retirement date. Add it with Edit on their profile.</p>
      )}
    </Card>
  );
}
