"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "@/components/ui/app-link";
import { Archive, ArchiveRestore, ArrowRight, Church, FileSpreadsheet, Loader2, Pencil, Plus, Search, Trash2, Upload, UserPlus, Users } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { useFeedback } from "@/components/ui/feedback";
import {
  createMinistry, updateMinistry, setMinistryArchived, addMinistryMembers, registerMinistryPerson,
  removeMinistryMember, searchMinistryCandidates, listMinistryMembers, importMinistryMembers, type MinistryMemberRow,
} from "@/app/actions/ministries";

type Ministry = { id: string; name: string; meetingNote: string | null; archived: boolean; members: number };

export function MinistriesClient({ ministries, max, canManage }: { ministries: Ministry[]; max: number; canManage: boolean }) {
  const { toast } = useFeedback();
  const router = useRouter();
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<Ministry | null>(null);
  const [managing, setManaging] = useState<Ministry | null>(null);
  const [busy, startBusy] = useTransition();

  const live = ministries.filter((m) => !m.archived);
  const archived = ministries.filter((m) => m.archived);
  const atLimit = max > 0 && live.length >= max;

  const archive = (m: Ministry, on: boolean) => startBusy(async () => {
    const r = await setMinistryArchived(m.id, on);
    if (!r.ok) { toast(r.error, "error"); return; }
    toast(r.message ?? "Saved", "success");
    router.refresh();
  });

  return (
    <div className="space-y-5">
      {canManage && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-ink-muted">{live.length} ministr{live.length === 1 ? "y" : "ies"}{max > 0 ? ` of ${max} your church is approved for` : ""}.</p>
          <Button type="button" disabled={atLimit} onClick={() => setCreating(true)}><Plus /> New ministry</Button>
        </div>
      )}
      {atLimit && <p className="text-xs text-ink-muted">You have reached the number of ministries your church is approved for. Archive one, or ask WorshipHQ support to raise it.</p>}

      {live.length === 0 ? (
        <Card className="p-8 text-center">
          <Church className="mx-auto size-10 text-ink-faint" aria-hidden />
          <p className="mt-3 font-semibold text-ink">No ministries yet</p>
          <p className="mt-1 text-sm text-ink-muted">Create one for a group that meets on its own - a mid-week service, a fellowship, an outreach arm.</p>
        </Card>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          {live.map((m) => (
            <Card key={m.id} className="flex flex-col gap-3 p-5">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <h3 className="truncate font-display text-lg font-semibold text-ink">{m.name}</h3>
                  {m.meetingNote && <p className="text-sm text-ink-muted">{m.meetingNote}</p>}
                </div>
                <span className="flex shrink-0 items-center gap-1 rounded-full bg-surface-2 px-2.5 py-1 text-xs text-ink-muted"><Users className="size-3.5" /> {m.members}</span>
              </div>
              <div className="mt-auto flex flex-wrap gap-2">
                <Link href={`/app/ministries/${m.id}`} className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-b from-primary-bright to-primary px-3.5 py-2 text-sm font-semibold text-white shadow-[0_8px_30px_-8px_rgba(13,148,136,0.5)] hover:-translate-y-0.5">Open <ArrowRight className="size-4" /></Link>
                <Button type="button" variant="secondary" size="sm" onClick={() => setManaging(m)}><Users /> Quick add</Button>
                {canManage && <Button type="button" variant="ghost" size="sm" onClick={() => setEditing(m)}><Pencil /> Edit</Button>}
                {canManage && <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => archive(m, true)}><Archive /> Archive</Button>}
              </div>
            </Card>
          ))}
        </div>
      )}

      {archived.length > 0 && (
        <div>
          <h2 className="mb-2 text-sm font-semibold text-ink-muted">Archived</h2>
          <div className="space-y-2">
            {archived.map((m) => (
              <div key={m.id} className="flex items-center justify-between gap-2 rounded-xl border border-line px-4 py-2.5 text-sm">
                <span className="text-ink">{m.name} <span className="text-ink-faint">· {m.members} members</span></span>
                {canManage && <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => archive(m, false)}><ArchiveRestore /> Restore</Button>}
              </div>
            ))}
          </div>
        </div>
      )}

      {creating && <EditModal onClose={() => setCreating(false)} />}
      {editing && <EditModal ministry={editing} onClose={() => setEditing(null)} />}
      {managing && <MembersModal ministry={managing} canManage={canManage} onClose={() => setManaging(null)} />}
    </div>
  );
}

function EditModal({ ministry, onClose }: { ministry?: Ministry; onClose: () => void }) {
  const { toast } = useFeedback();
  const router = useRouter();
  const [name, setName] = useState(ministry?.name ?? "");
  const [note, setNote] = useState(ministry?.meetingNote ?? "");
  const [saving, startSave] = useTransition();

  const save = () => startSave(async () => {
    const r = ministry ? await updateMinistry(ministry.id, name, note) : await createMinistry(name, note);
    if (!r.ok) { toast(r.error, "error"); return; }
    toast(r.message ?? "Saved", "success");
    router.refresh();
    onClose();
  });

  return (
    <Modal open onClose={onClose} title={ministry ? "Edit ministry" : "New ministry"}>
      <div className="space-y-3">
        <div>
          <Label htmlFor="mn-name">Name</Label>
          <Input id="mn-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Tuesday Fellowship" maxLength={80} autoFocus />
        </div>
        <div>
          <Label htmlFor="mn-note">When it meets (optional)</Label>
          <Input id="mn-note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Tuesdays, 6pm" maxLength={120} />
        </div>
      </div>
      <div className="mt-5 flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
        <Button type="button" disabled={saving || !name.trim()} onClick={save}>{saving ? <><Loader2 className="animate-spin" /> Saving…</> : ministry ? "Save" : "Create"}</Button>
      </div>
    </Modal>
  );
}

function MembersModal({ ministry, canManage, onClose }: { ministry: Ministry; canManage: boolean; onClose: () => void }) {
  const { toast } = useFeedback();
  const router = useRouter();
  const [members, setMembers] = useState<MinistryMemberRow[] | null>(null);
  const [tab, setTab] = useState<"list" | "add" | "new" | "import">("list");

  const reload = () => listMinistryMembers(ministry.id).then(setMembers).catch(() => setMembers([]));
  useEffect(() => { let live = true; listMinistryMembers(ministry.id).then((r) => live && setMembers(r)).catch(() => live && setMembers([])); return () => { live = false; }; }, [ministry.id]);

  const remove = async (personId: string) => {
    const r = await removeMinistryMember(ministry.id, personId);
    if (!r.ok) { toast(r.error, "error"); return; }
    setMembers((m) => (m ?? []).filter((x) => x.personId !== personId));
    router.refresh();
  };

  return (
    <Modal open onClose={onClose} title={`${ministry.name}: members`} wide>
      {canManage && (
        <div className="mb-4 inline-flex gap-0.5 rounded-xl border border-line bg-surface-2 p-1 text-sm">
          {([["list", "Members"], ["add", "Add existing"], ["new", "Register new"], ["import", "Import file"]] as const).map(([k, label]) => (
            <button key={k} type="button" onClick={() => setTab(k)} className={`rounded-lg px-3 py-1.5 font-medium ${tab === k ? "bg-surface text-ink shadow-sm" : "text-ink-muted"}`}>{label}</button>
          ))}
        </div>
      )}

      {tab === "list" && (
        members === null ? <p className="flex items-center gap-2 text-sm text-ink-muted"><Loader2 className="size-4 animate-spin" /> Loading…</p>
        : members.length === 0 ? <p className="text-sm text-ink-muted">No members yet. Use <b>Add existing</b> or <b>Register new</b>.</p>
        : <ul className="divide-y divide-line">
            {members.map((m) => (
              <li key={m.personId} className="flex items-center justify-between gap-2 py-2.5 text-sm">
                <span className="min-w-0"><span className="font-medium text-ink">{m.name}</span>{(m.memberId || m.phone) && <span className="text-ink-faint"> · {m.memberId || m.phone}</span>}{m.ministryOnly && <span className="ml-2 rounded bg-surface-2 px-1.5 py-0.5 text-[11px] text-ink-muted">Ministry only</span>}</span>
                {canManage && <Button type="button" variant="ghost" size="icon" aria-label="Remove" onClick={() => remove(m.personId)}><Trash2 /></Button>}
              </li>
            ))}
          </ul>
      )}

      {tab === "add" && canManage && <AddExisting ministryId={ministry.id} onAdded={() => { reload(); router.refresh(); }} />}
      {tab === "new" && canManage && <RegisterNew ministryId={ministry.id} onAdded={() => { reload(); router.refresh(); setTab("list"); }} />}
      {tab === "import" && canManage && <ImportTab ministryId={ministry.id} onDone={() => { reload(); router.refresh(); }} />}
    </Modal>
  );
}

function ImportTab({ ministryId, onDone }: { ministryId: string; onDone: () => void }) {
  const { toast } = useFeedback();
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ imported: number; updated: number; skipped: number; total: number; sample: string[] } | null>(null);

  const run = async () => {
    if (!file) return;
    setBusy(true);
    setResult(null);
    const fd = new FormData();
    fd.set("ministryId", ministryId);
    fd.set("file", file);
    const r = await importMinistryMembers(fd).catch(() => ({ ok: false as const, error: "That import did not go through." }));
    setBusy(false);
    if (!r.ok) { toast(r.error, "error"); return; }
    setResult({ imported: r.imported, updated: r.updated, skipped: r.skipped, total: r.total, sample: r.sample });
    toast(`${r.imported} added${r.updated ? `, ${r.updated} updated` : ""}`, "success");
    setFile(null);
    onDone();
  };

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-line bg-surface-2 p-3 text-sm text-ink-muted">
        <p>Upload an <b>Excel</b> (.xlsx) or <b>CSV</b> file with your members. WorshipHQ reads three things:</p>
        <ul className="mt-2 list-disc space-y-0.5 pl-5">
          <li><b>Name</b> (full name in one column, or First name / Last name columns)</li>
          <li><b>Phone number</b></li>
          <li><b>Date of birth</b> - dates like <b>20/12/2000</b> are read day first (day/month/year)</li>
        </ul>
        <p className="mt-2">It works out which column is which from the data, so it still finds the phone numbers even if a column has no heading. Re-uploading the same file <b>fills in people already here</b> (for example a missing phone) instead of adding them twice.</p>
        <p className="mt-1">Everyone is added to your church records, tagged <b>ministry-only</b>, and linked to this ministry.</p>
      </div>

      <label className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-line px-4 py-8 text-center hover:border-primary/50">
        <FileSpreadsheet className="size-9 text-ink-faint" aria-hidden />
        <span className="text-sm font-medium text-ink">{file ? file.name : "Choose an Excel or CSV file"}</span>
        <span className="text-xs text-ink-faint">.xlsx, .csv or .txt</span>
        <input type="file" accept=".csv,.tsv,.txt,.xlsx,text/csv" className="hidden" onChange={(e) => { setFile(e.target.files?.[0] ?? null); setResult(null); }} />
      </label>

      <Button type="button" disabled={!file || busy} onClick={run}>{busy ? <><Loader2 className="animate-spin" /> Importing…</> : <><Upload /> Import members</>}</Button>

      {result && (
        <div className="rounded-xl border border-success/30 bg-success/10 p-3 text-sm">
          <p className="font-semibold text-ink">{result.imported} added{result.updated > 0 ? `, ${result.updated} already here and filled in` : ""}{result.skipped > 0 ? `, ${result.skipped} skipped` : ""} (of {result.total} rows).</p>
          {result.sample.length > 0 && <p className="mt-1 text-ink-muted">For example: {result.sample.join(", ")}.</p>}
        </div>
      )}
    </div>
  );
}

function AddExisting({ ministryId, onAdded }: { ministryId: string; onAdded: () => void }) {
  const { toast } = useFeedback();
  const [q, setQ] = useState("");
  const [results, setResults] = useState<{ value: string; label: string; sub?: string }[]>([]);
  const [loading, setLoading] = useState(false);
  const [adding, setAdding] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    const t = setTimeout(() => {
      setLoading(true);
      searchMinistryCandidates(ministryId, q).then((r) => { if (live) { setResults(r); setLoading(false); } }).catch(() => live && setLoading(false));
    }, 250);
    return () => { live = false; clearTimeout(t); };
  }, [q, ministryId]);

  const add = async (id: string) => {
    setAdding(id);
    const r = await addMinistryMembers(ministryId, [id]);
    setAdding(null);
    if (!r.ok) { toast(r.error, "error"); return; }
    toast(r.message ?? "Added", "success");
    setResults((rs) => rs.filter((x) => x.value !== id));
    onAdded();
  };

  return (
    <div>
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-faint" aria-hidden />
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search your members by name, phone or ID" className="pl-9" autoFocus />
      </div>
      <div className="mt-3 max-h-72 overflow-y-auto">
        {loading ? <p className="py-3 text-sm text-ink-muted"><Loader2 className="inline size-4 animate-spin" /> Searching…</p>
        : results.length === 0 ? <p className="py-3 text-sm text-ink-muted">No members found.</p>
        : <ul className="divide-y divide-line">
            {results.map((p) => (
              <li key={p.value} className="flex items-center justify-between gap-2 py-2.5 text-sm">
                <span className="min-w-0"><span className="font-medium text-ink">{p.label}</span>{p.sub && <span className="text-ink-faint"> · {p.sub}</span>}</span>
                <Button type="button" size="sm" variant="secondary" disabled={adding === p.value} onClick={() => add(p.value)}>{adding === p.value ? <Loader2 className="animate-spin" /> : <><UserPlus /> Add</>}</Button>
              </li>
            ))}
          </ul>}
      </div>
    </div>
  );
}

function RegisterNew({ ministryId, onAdded }: { ministryId: string; onAdded: () => void }) {
  const { toast } = useFeedback();
  const [firstName, setFirst] = useState("");
  const [lastName, setLast] = useState("");
  const [phone, setPhone] = useState("");
  const [saving, startSave] = useTransition();

  const save = () => startSave(async () => {
    const r = await registerMinistryPerson(ministryId, { firstName, lastName, phone });
    if (!r.ok) { toast(r.error, "error"); return; }
    toast(r.message ?? "Added", "success");
    setFirst(""); setLast(""); setPhone("");
    onAdded();
  });

  return (
    <div className="space-y-3">
      <p className="text-sm text-ink-muted">For someone who only comes to this ministry. They are added to your church records and tagged as ministry-only.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <div><Label htmlFor="rn-first">First name</Label><Input id="rn-first" value={firstName} onChange={(e) => setFirst(e.target.value)} maxLength={60} /></div>
        <div><Label htmlFor="rn-last">Last name</Label><Input id="rn-last" value={lastName} onChange={(e) => setLast(e.target.value)} maxLength={60} /></div>
      </div>
      <div><Label htmlFor="rn-phone">Phone (optional)</Label><Input id="rn-phone" type="tel" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={30} /></div>
      <Button type="button" disabled={saving || !firstName.trim() || !lastName.trim()} onClick={save}>{saving ? <><Loader2 className="animate-spin" /> Saving…</> : <><UserPlus /> Add to ministry</>}</Button>
    </div>
  );
}
