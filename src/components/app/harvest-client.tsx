"use client";

import { usePagedList } from "@/components/ui/list-pager";
import { PhoneInput } from "@/components/ui/phone-input";
import { useState, useMemo, useEffect, useTransition } from "react";
import { searchPickerPeople } from "@/app/actions/lists";
import { useRouter } from "next/navigation";
import Link from "@/components/ui/app-link";
import {
  Search, Plus, Trash2, Pencil, Send, Download, Calendar, Settings2,
  Smartphone, CreditCard, Banknote, Users, UserPlus,
  CheckCircle2, Target, Wheat, Crown, X, Check, AlertTriangle, MessageSquare, Mail, Loader2,
} from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Avatar } from "@/components/ui/avatar";
import { Input, Label } from "@/components/ui/input";
import { StatCard } from "@/components/app/stat-card";
import { SubmitButton } from "@/components/ui/submit-button";
import { useFeedback } from "@/components/ui/feedback";
import { setHarvestDate, recordHarvestContributions, recordHarvestTotal, createVisitorForHarvest, deleteHarvestContribution, editHarvestContribution, deleteHarvest, saveHarvestTemplate, type HarvestEntry } from "@/app/actions/harvest";
import { AccountSelect, type AccountOption } from "@/components/app/account-select";
import { formatCurrency } from "@/config/brand";
import { wideYears } from "@/lib/years";
import { formatDate, cn } from "@/lib/utils";
import type { HarvestData, HarvestContributionRow } from "@/lib/data/harvest";
import { DEFAULT_HARVEST_RECEIPT } from "@/lib/harvest/receipt";
import { BIN_TOAST, RECYCLE_BIN_DAYS } from "@/lib/recycle-bin-config";
import { confirmBinDelete } from "@/lib/recycle-bin-events";

import { matchesPerson } from "@/lib/search";
const methods = ["MTN MoMo", "Telecel Cash", "AirtelTigo", "Card", "Cash"] as const;
const methodIcon: Record<string, typeof Smartphone> = {
  "MTN MoMo": Smartphone, "Telecel Cash": Smartphone, AirtelTigo: Smartphone, Card: CreditCard, Cash: Banknote,
};

type LocalEntry = {
  personId: string | null;
  name: string;
  phone: string;
  type: "member" | "visitor";
  amount: string;
  method: string;
};

export function HarvestClient({
  harvest,
  contributions,
  totalRaised,
  contributorCount,
  memberCount,
  visitorCount,
  anonymousTotal,
  envelopeCount,
  year,
  accounts = [],
  canWrite,
  openPledges = [],
  harvestTemplate,
}: HarvestData & { year: number; accounts?: AccountOption[]; canWrite: boolean; openPledges?: OpenPledge[]; harvestTemplate: string | null }) {
  const [tab, setTab] = useState<"record" | "contributions" | "report">(harvest ? "contributions" : "record");
  const [selectedYear, setSelectedYear] = useState(year);
  const currentYear = new Date().getFullYear();
  const years = wideYears();
  const needsRefresh = selectedYear !== year;

  return (
    <div className="space-y-5">
      {/* Year selector */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-2 rounded-xl border border-line bg-surface px-3 py-2">
          <Calendar className="size-4 text-ink-faint" />
          <select value={selectedYear} onChange={(e) => setSelectedYear(Number(e.target.value))} className="bg-transparent text-sm font-medium outline-none">
            {years.map((y) => <option key={y} value={y}>{y}</option>)}
          </select>
        </div>
        {needsRefresh && (
          <a href={`/app/harvest?year=${selectedYear}`}>
            <Button size="sm" variant="secondary">Load {selectedYear}</Button>
          </a>
        )}
        {harvest && <span className="text-sm text-ink-muted">{harvest.title} - {harvest.date ? formatDate(harvest.date) : "Date not set"}</span>}
      </div>

      {/* Stats */}
      <div className={cn("grid gap-4 sm:grid-cols-2", anonymousTotal > 0 ? "lg:grid-cols-5" : "lg:grid-cols-4")}>
        <StatCard label="Total raised" value={totalRaised} prefix="₵" icon={Wheat} />
        <StatCard label="Contributors" value={contributorCount} icon={Users} />
        <StatCard label="Members" value={memberCount} icon={Crown} />
        <StatCard label="Visitors" value={visitorCount} icon={UserPlus} />
        {anonymousTotal > 0 && (
          <StatCard label={envelopeCount > 0 ? `Envelopes (${envelopeCount})` : "Counted totals"} value={anonymousTotal} prefix="₵" icon={Mail} />
        )}
      </div>

      {/* Goal progress */}
      {harvest?.goal && harvest.goal > 0 && (
        <Card className="p-5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Target className="size-5 text-primary-bright" />
              <span className="font-display text-sm font-semibold">Goal: {formatCurrency(harvest.goal)}</span>
            </div>
            <span className="text-sm font-semibold text-success">{Math.min(100, Math.round((totalRaised / harvest.goal) * 100))}%</span>
          </div>
          <div className="mt-2 h-3 overflow-hidden rounded-full bg-surface-2">
            <div className="h-full rounded-full bg-primary transition-[width]" style={{ width: `${Math.min(100, (totalRaised / harvest.goal) * 100)}%` }} />
          </div>
          <div className="mt-1 flex justify-between text-xs text-ink-faint">
            <span>{formatCurrency(totalRaised)} raised</span>
            <span>{formatCurrency(Math.max(0, harvest.goal - totalRaised))} remaining</span>
          </div>
        </Card>
      )}

      {/* Tabs */}
      <div className="flex gap-1 rounded-xl bg-surface-2 p-1">
        {(canWrite ? [
          { id: "record" as const, label: harvest ? "Add contributions" : "Setup harvest", icon: harvest ? Plus : Settings2 },
          { id: "contributions" as const, label: "Contributions", icon: Users },
          { id: "report" as const, label: "Report", icon: Download },
        ] : [
          { id: "contributions" as const, label: "Contributions", icon: Users },
          { id: "report" as const, label: "Report", icon: Download },
        ]).map((t) => (
          <button key={t.id} onClick={() => setTab(t.id)}
            className={cn("flex flex-1 items-center justify-center gap-2 rounded-lg px-4 py-2.5 text-sm font-medium transition-colors",
              tab === t.id ? "bg-surface text-ink shadow-sm" : "text-ink-muted hover:text-ink")}>
            <t.icon className="size-4" /> {t.label}
          </button>
        ))}
      </div>

      {tab === "record" && canWrite && !harvest && <HarvestSetup year={year} />}
      {tab === "record" && canWrite && harvest && (
        <>
          <HarvestEditBar harvest={harvest} year={year} />
          <HarvestTemplateEditor template={harvestTemplate} />
          <RecordModeSwitch year={year} accounts={accounts} harvestDate={harvest.date} openPledges={openPledges} />
        </>
      )}
      {tab === "contributions" && <ContributionsList contributions={contributions} canWrite={canWrite} />}
      {tab === "report" && <HarvestReport contributions={contributions} totalRaised={totalRaised} contributorCount={contributorCount} memberCount={memberCount} visitorCount={visitorCount} anonymousTotal={anonymousTotal} envelopeCount={envelopeCount} harvest={harvest} year={year} />}
    </div>
  );
}

/* ────── Harvest Setup ────── */

function HarvestSetup({ year }: { year: number }) {
  const { toast } = useFeedback();
  const handleSetup = async (fd: FormData) => {
    const res = await setHarvestDate(fd);
    if (!res.ok) toast(res.error ?? "Failed", "error");
  };
  return (
    <Card className="p-6">
      <h3 className="font-display text-lg font-semibold">Setup {year} Harvest</h3>
      <p className="mt-1 text-sm text-ink-muted">Set the harvest date and optional fundraising goal before recording contributions.</p>
      <form action={handleSetup} className="mt-5 space-y-4">
        <input type="hidden" name="year" value={year} />
        <div className="grid grid-cols-2 gap-4">
          <div>
            <Label htmlFor="title">Harvest title</Label>
            <Input id="title" name="title" defaultValue="Annual Harvest" placeholder="Annual Harvest" />
          </div>
          <div>
            <Label htmlFor="date">Harvest date</Label>
            <Input id="date" name="date" type="date" />
          </div>
        </div>
        <div>
          <Label htmlFor="goal">Goal amount (optional)</Label>
          <Input id="goal" name="goal" type="number" inputMode="decimal" min="0" step="0.01" placeholder="e.g. 50000" />
        </div>
        <SubmitButton successMessage="Harvest created">Create harvest</SubmitButton>
      </form>
    </Card>
  );
}

/* ────── Harvest Edit / Delete Bar ────── */

function HarvestEditBar({ harvest, year }: { harvest: NonNullable<HarvestData["harvest"]>; year: number }) {
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [pending, startTransition] = useTransition();
  const { toast } = useFeedback();

  const handleDelete = () => {
    startTransition(async () => {
      const res = await deleteHarvest(year);
      if (!res.ok) toast(res.error ?? "Failed to delete harvest", "error");
      else toast(BIN_TOAST, "success");
      setConfirming(false);
      router.refresh();
    });
  };

  return (
    <Card className="flex items-center justify-between p-4">
      <div className="flex items-center gap-3">
        <Settings2 className="size-5 text-ink-faint" />
        <div>
          <h4 className="text-sm font-semibold">{harvest.title}</h4>
          <p className="text-xs text-ink-faint">
            {harvest.date ? formatDate(harvest.date) : "No date set"}
            {harvest.goal ? ` · Goal: ${formatCurrency(harvest.goal)}` : ""}
          </p>
        </div>
      </div>
      {!confirming ? (
        <Button variant="ghost" size="sm" onClick={() => setConfirming(true)} className="text-danger hover:bg-danger/10">
          <Trash2 className="size-4" /> Delete harvest
        </Button>
      ) : (
        <div className="flex items-center gap-2">
          <span className="flex items-center gap-1 text-xs text-danger">
            <AlertTriangle className="size-3.5" /> Delete this harvest and its contributions? You can restore it for {RECYCLE_BIN_DAYS} days.
          </span>
          <Button size="sm" variant="ghost" onClick={() => setConfirming(false)} disabled={pending}>
            <X className="size-4" /> Cancel
          </Button>
          <Button size="sm" onClick={handleDelete} disabled={pending} className="bg-danger text-white hover:bg-danger/90">
            {pending ? <div className="size-4 animate-spin rounded-full border-2 border-white border-t-transparent" /> : <Trash2 className="size-4" />}
            Confirm
          </Button>
        </div>
      )}
    </Card>
  );
}

/* ────── Harvest Template Editor ────── */

function HarvestTemplateEditor({ template }: { template: string | null }) {
  const [show, setShow] = useState(false);
  const [text, setText] = useState(template || DEFAULT_HARVEST_RECEIPT);
  const [saving, startTransition] = useTransition();
  const { toast } = useFeedback();

  const handleSave = () => {
    startTransition(async () => {
      const fd = new FormData();
      fd.set("template", text);
      const res = await saveHarvestTemplate(fd);
      if (res.ok) toast("Harvest message template saved", "success");
      else toast(res.error ?? "Failed to save", "error");
    });
  };

  return (
    <div>
      <button
        onClick={() => setShow(!show)}
        className="flex items-center gap-2 text-sm font-medium text-primary hover:text-primary/80 transition-colors"
      >
        <MessageSquare className="size-4" />
        {show ? "Hide" : "Edit"} harvest receipt message
      </button>
      {show && (
        <Card className="mt-3 p-4 space-y-3">
          <div>
            <Label className="text-sm font-medium">SMS receipt template</Label>
            <p className="text-xs text-ink-faint mt-0.5">
              Use {"{name}"}, {"{amount}"}, and {"{church}"} as placeholders.
            </p>
          </div>
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={3}
            className="w-full rounded-xl border border-line bg-surface px-4 py-3 text-sm outline-none focus:border-primary/50 focus:ring-2 focus:ring-primary/25 resize-none"
          />
          <div className="flex items-center gap-2">
            <Button size="sm" onClick={handleSave} disabled={saving}>
              {saving ? "Saving…" : "Save template"}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setText(DEFAULT_HARVEST_RECEIPT)}>
              Reset to default
            </Button>
          </div>
        </Card>
      )}
    </div>
  );
}

/* ────── Contribution Recorder ────── */

/* ────── Record: named contributions or a counted total ────── */

function RecordModeSwitch({ year, accounts, harvestDate, openPledges }: { year: number; accounts: AccountOption[]; harvestDate: string | null; openPledges: OpenPledge[] }) {
  const [mode, setMode] = useState<"named" | "total">("named");
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="How to record">
        {([
          ["named", "Named contributions", Users],
          ["total", "Counted total (envelopes)", Mail],
        ] as const).map(([key, label, Icon]) => (
          <button
            key={key}
            type="button"
            onClick={() => setMode(key)}
            className={cn(
              "flex items-center gap-1.5 rounded-lg border px-3 py-2 text-sm font-medium transition-colors",
              mode === key ? "border-primary/50 bg-primary/10 text-ink" : "border-line text-ink-muted hover:bg-surface-2",
            )}
          >
            <Icon className="size-4" /> {label}
          </button>
        ))}
      </div>
      {mode === "named" ? (
        <ContributionRecorder year={year} accounts={accounts} openPledges={openPledges} />
      ) : (
        <TotalRecorder year={year} accounts={accounts} harvestDate={harvestDate} />
      )}
    </div>
  );
}

/** One counted lump sum with no names, e.g. anonymous envelopes totalled after service. */
function TotalRecorder({ year, accounts, harvestDate }: { year: number; accounts: AccountOption[]; harvestDate: string | null }) {
  const router = useRouter();
  const { toast } = useFeedback();
  const today = new Date().toISOString().slice(0, 10);
  const defaultAccountId = accounts.find((a) => a.isDefault)?.id ?? accounts[0]?.id ?? "";
  const [amount, setAmount] = useState("");
  const [envelopes, setEnvelopes] = useState("");
  const [label, setLabel] = useState("Anonymous envelopes");
  const [date, setDate] = useState(harvestDate && harvestDate.slice(0, 10) <= today ? harvestDate.slice(0, 10) : today);
  const [note, setNote] = useState("");
  const [accountId, setAccountId] = useState(defaultAccountId);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const value = Number(amount) || 0;
  const count = Number(envelopes) || 0;

  async function save() {
    setError("");
    if (value <= 0) return setError("Enter the total amount counted.");
    setSaving(true);
    try {
      const res = await recordHarvestTotal(year, { amount: value, envelopeCount: envelopes ? count : null, label, method: "Cash", date, note }, accountId || null);
      if (!res.ok) return setError(res.error ?? "Could not save the total.");
      toast(`${formatCurrency(value, { decimals: true })} added to the harvest`, "success");
      setAmount("");
      setEnvelopes("");
      setNote("");
      router.refresh();
    } catch {
      setError("Could not save the total. Try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card className="p-6">
      <div className="mb-5">
        <h3 className="font-display text-lg font-semibold">Record a counted total</h3>
        <p className="text-sm text-ink-muted">
          For envelopes or cash given without names. Count it, then enter the total once. No receipts are sent.
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <Label htmlFor="tAmount">Total counted</Label>
          <div className="relative">
            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-ink-faint">₵</span>
            <Input id="tAmount" type="number" min="0.01" step="0.01" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" className="pl-8 text-lg font-semibold" />
          </div>
        </div>
        <div>
          <Label htmlFor="tEnvelopes">Number of envelopes <span className="font-normal text-ink-faint">(optional)</span></Label>
          <Input id="tEnvelopes" type="number" min="1" step="1" inputMode="numeric" value={envelopes} onChange={(e) => setEnvelopes(e.target.value)} placeholder="e.g. 48" />
        </div>
        <div>
          <Label htmlFor="tLabel">Label</Label>
          <Input id="tLabel" value={label} onChange={(e) => setLabel(e.target.value)} maxLength={120} placeholder="Anonymous envelopes" />
        </div>
        <div>
          <Label htmlFor="tDate">Date</Label>
          <Input id="tDate" type="date" value={date} max={today} onChange={(e) => setDate(e.target.value)} />
        </div>
      </div>

      <div className="mt-4">
        <Label htmlFor="tNote">Note <span className="font-normal text-ink-faint">(optional)</span></Label>
        <Input id="tNote" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} placeholder="e.g. Counted by Bro. Kofi and Sis. Ama after 2nd service" />
      </div>

      {accounts.length > 1 && (
        <div className="mt-4 max-w-xs">
          <AccountSelect accounts={accounts} value={accountId} onChange={setAccountId} label="Deposit into" />
        </div>
      )}

      {error && <p className="mt-4 text-sm text-danger">{error}</p>}

      <div className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-primary/20 bg-primary/5 px-5 py-4">
        <div>
          <div className="text-sm text-ink-muted">{label.trim() || "Anonymous envelopes"}{count > 0 ? ` · ${count} envelope${count === 1 ? "" : "s"}` : ""}</div>
          <div className="font-display text-2xl font-bold">{formatCurrency(value, { decimals: true })}</div>
        </div>
        <Button onClick={save} disabled={saving || value <= 0} size="lg">
          {saving ? <><Loader2 className="size-4 animate-spin" /> Saving total…</> : <><Plus className="size-4" /> Add to harvest</>}
        </Button>
      </div>
    </Card>
  );
}

/** A pledge toward this harvest that is not fully paid yet. */
type OpenPledge = { personId: string | null; name: string; owed: number };

/** A member offered by the server-side search in the recorder. */
type HarvestMember = { id: string; name: string; phone: string | null; photoUrl: string | null };

function ContributionRecorder({ year, accounts, openPledges }: { year: number; accounts: AccountOption[]; openPledges: OpenPledge[] }) {
  const router = useRouter();
  const [entries, setEntries] = useState<LocalEntry[]>([]);
  const [search, setSearch] = useState("");
  const [showList, setShowList] = useState(false);
  const [method, setMethod] = useState<string>("Cash");
  const [showVisitorForm, setShowVisitorForm] = useState(false);
  const [pending, startTransition] = useTransition();
  const { toast, showBusy, hideBusy } = useFeedback();
  const defaultAccountId = accounts.find((a) => a.isDefault)?.id ?? accounts[0]?.id ?? "";
  const [accountId, setAccountId] = useState(defaultAccountId);

  // Members are looked up on the server as you type (after a 300ms pause), so none are loaded with the page.
  const [filtered, setFiltered] = useState<HarvestMember[]>([]);
  const [looking, setLooking] = useState(false);
  useEffect(() => {
    if (!showList) return;
    let live = true;
    setLooking(true);
    const t = setTimeout(() => {
      searchPickerPeople("harvest", search.trim(), { who: "activeOrVisitor" })
        .then((res) => { if (live) setFiltered(res.map((o) => ({ id: o.value, name: o.label, phone: o.phone ?? null, photoUrl: o.photoUrl ?? null }))); })
        .catch(() => { if (live) setFiltered([]); })
        .finally(() => { if (live) setLooking(false); });
    }, search ? 300 : 0);
    return () => { live = false; clearTimeout(t); };
  }, [search, showList]);

  const owes = (e: LocalEntry) => openPledges.find((p) => (p.personId ? p.personId === e.personId : p.name.trim().toLowerCase() === e.name.trim().toLowerCase()));

  const addMember = (m: HarvestMember) => {
    setEntries((prev) => [...prev, {
      personId: m.id,
      name: m.name,
      phone: m.phone ?? "",
      type: "member",
      amount: "",
      method,
    }]);
    setSearch("");
    setShowList(false);
  };

  const addVisitor = async (fd: FormData) => {
    const res = await createVisitorForHarvest(fd);
    if (res.ok && res.person) {
      setEntries((prev) => [...prev, {
        personId: res.person!.id,
        name: `${res.person!.firstName} ${res.person!.lastName}`,
        phone: res.person!.phone ?? "",
        type: "visitor",
        amount: "",
        method,
      }]);
      setShowVisitorForm(false);
      toast("Visitor added", "success");
    } else {
      toast(res.error ?? "Failed", "error");
    }
  };

  const updateAmount = (idx: number, val: string) => setEntries((prev) => prev.map((e, i) => i === idx ? { ...e, amount: val } : e));
  const updateMethod = (idx: number, val: string) => setEntries((prev) => prev.map((e, i) => i === idx ? { ...e, method: val } : e));
  const removeEntry = (idx: number) => setEntries((prev) => prev.filter((_, i) => i !== idx));

  const totalAmount = entries.reduce((s, e) => s + (Number(e.amount) || 0), 0);
  const validEntries = entries.filter((e) => Number(e.amount) > 0);

  const handleSubmit = () => {
    if (!validEntries.length) { toast("Add at least one entry with an amount", "error"); return; }
    showBusy("Recording contributions & sending receipts…");
    startTransition(async () => {
      const batch: HarvestEntry[] = validEntries.map((e) => ({
        personId: e.personId,
        donorName: e.name,
        donorPhone: e.phone,
        donorType: e.type,
        amount: Number(e.amount),
        method: e.method,
      }));
      const result = await recordHarvestContributions(year, batch, accountId || null);
      hideBusy();
      if (result.ok) {
        toast(`${result.recorded} recorded, ${result.smsSent} receipts sent${result.insufficientCredits ? " (credits ran out)" : ""}`, result.insufficientCredits ? "error" : "success");
        setEntries([]);
        router.refresh();
      } else {
        toast(result.error ?? "Failed", "error");
      }
    });
  };

  return (
    <Card className="p-6">
      <div className="mb-5 flex items-center justify-between">
        <div>
          <h3 className="font-display text-lg font-semibold">Record harvest contributions</h3>
          <p className="text-sm text-ink-muted">Add church members or visitors. SMS receipts sent automatically.</p>
        </div>
        <Badge variant="outline">{entries.length} entries</Badge>
      </div>

      {/* Default method */}
      <div className="mb-4">
        <label className="mb-1.5 block text-sm font-medium text-ink-muted">Default payment method</label>
        <div className="flex flex-wrap gap-2">
          {methods.map((m) => {
            const Icon = methodIcon[m];
            return (
              <button key={m} type="button" onClick={() => setMethod(m)}
                className={cn("flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium transition-colors",
                  method === m ? "border-primary/50 bg-primary/10 text-ink" : "border-line text-ink-muted hover:bg-surface-2")}>
                <Icon className="size-3.5" /> {m}
              </button>
            );
          })}
        </div>
      </div>

      {/* Add person */}
      <div className="mb-4 flex gap-2">
        <div className="relative flex-1" data-arrow-list>
          <div className="flex items-center gap-2 rounded-xl border border-line bg-surface px-3.5 py-2.5 focus-within:border-primary/60 focus-within:ring-2 focus-within:ring-primary/30">
            <Search className="size-4 text-ink-faint" />
            <input value={search} onChange={(e) => { setSearch(e.target.value); setShowList(true); }} onFocus={() => setShowList(true)}
              placeholder="Search by name, phone or member ID…" aria-label="Search members by name, phone or member ID" className="flex-1 bg-transparent text-sm outline-none placeholder:text-ink-faint" />
          </div>
          {showList && (
            <>
              <div className="fixed inset-0 z-10" onClick={() => setShowList(false)} />
              <div className="absolute left-0 right-0 top-full z-20 mt-1 max-h-60 overflow-y-auto overscroll-contain rounded-xl border border-line bg-surface shadow-xl">
                {filtered.length === 0 ? (
                  <div className="p-4 text-center text-sm text-ink-faint">{looking ? "Searching…" : "No members found"}</div>
                ) : filtered.map((m) => (
                  <button key={m.id} onClick={() => addMember(m)}
                    className="flex w-full items-center gap-3 px-4 py-2.5 text-left text-sm transition-colors hover:bg-surface-2">
                    <Avatar name={m.name} src={m.photoUrl ?? undefined} size="sm" />
                    <div className="min-w-0 flex-1">
                      <div className="font-medium">{m.name}</div>
                      {m.phone && <div className="text-xs text-ink-faint">{m.phone}</div>}
                    </div>
                    <Plus className="size-4 text-ink-faint" />
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
        <Button variant="secondary" onClick={() => setShowVisitorForm(!showVisitorForm)}>
          <UserPlus className="size-4" /> Visitor
        </Button>
      </div>

      {/* Visitor form */}
      {showVisitorForm && (
        <Card className="mb-4 border-primary/20 bg-primary/5 p-4">
          <h4 className="mb-3 text-sm font-semibold">Add visitor</h4>
          <form action={addVisitor} className="space-y-3">
            <div className="grid grid-cols-3 gap-3">
              <div><Label htmlFor="vFirstName">First name</Label><Input id="vFirstName" name="firstName" required placeholder="Kwame" /></div>
              <div><Label htmlFor="vLastName">Last name</Label><Input id="vLastName" name="lastName" required placeholder="Mensah" /></div>
              <div><Label htmlFor="vPhone">Phone</Label><PhoneInput id="vPhone" name="phone" /></div>
            </div>
            <div className="flex gap-2">
              <SubmitButton size="sm" pendingLabel="Adding…" successMessage="">Add visitor</SubmitButton>
              <Button type="button" size="sm" variant="ghost" onClick={() => setShowVisitorForm(false)}>Cancel</Button>
            </div>
          </form>
        </Card>
      )}

      {/* Entries list */}
      {entries.length > 0 && (
        <div className="mb-4 space-y-2">
          {entries.map((entry, idx) => (
            <div key={idx} className="flex items-center gap-3 rounded-xl border border-line bg-surface-2/50 px-4 py-3">
              <Avatar name={entry.name} size="sm" />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-medium">{entry.name}</span>
                  <Badge variant={entry.type === "member" ? "success" : "warning"} className="text-[10px]">
                    {entry.type === "member" ? "Member" : "Visitor"}
                  </Badge>
                </div>
                {entry.phone && <div className="text-xs text-ink-faint">{entry.phone}</div>}
                {owes(entry) && (
                  <p className="mt-1 text-xs text-warning">
                    Has a pledge with {formatCurrency(owes(entry)!.owed, { decimals: true })} left to pay. If this money is for the pledge, record it in <Link href="/app/pledges" className="font-semibold underline">Pledges</Link> instead. It shows here by itself.
                  </p>
                )}
              </div>
              <div className="flex items-center gap-2">
                <div className="relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs text-ink-faint">₵</span>
                  <input type="number" inputMode="decimal" min="1" step="0.01" value={entry.amount} onChange={(e) => updateAmount(idx, e.target.value)} placeholder="0.00"
                    className="w-28 rounded-lg border border-line bg-surface py-2 pl-7 pr-3 text-right text-sm font-medium outline-none focus:border-primary/50 focus:ring-2 focus:ring-primary/25" />
                </div>
                <select value={entry.method} onChange={(e) => updateMethod(idx, e.target.value)} className="rounded-lg border border-line bg-surface px-2 py-2 text-xs outline-none">
                  {methods.map((m) => <option key={m} value={m}>{m}</option>)}
                </select>
                <button onClick={() => removeEntry(idx)} className="grid size-8 place-items-center rounded-lg text-ink-faint hover:bg-danger/10 hover:text-danger">
                  <Trash2 className="size-4" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Account picker */}
      {entries.length > 0 && accounts.length > 1 && (
        <div className="mb-4 max-w-xs">
          <AccountSelect accounts={accounts} value={accountId} onChange={setAccountId} label="Deposit harvest into" />
        </div>
      )}

      {/* Submit */}
      {entries.length > 0 && (
        <div className="flex items-center justify-between rounded-xl border border-primary/20 bg-primary/5 px-5 py-4">
          <div>
            <div className="text-sm text-ink-muted">{validEntries.length} valid entries</div>
            <div className="font-display text-2xl font-bold">{formatCurrency(totalAmount, { decimals: true })}</div>
            {accounts.length === 1 && (
              <div className="mt-1"><AccountSelect accounts={accounts} value={accountId} onChange={setAccountId} /></div>
            )}
          </div>
          <Button onClick={handleSubmit} disabled={pending || !validEntries.length} size="lg">
            {pending ? (<><div className="size-4 animate-spin rounded-full border-2 border-white border-t-transparent" /> Sending…</>) : (<><Send className="size-4" /> Record & send receipts</>)}
          </Button>
        </div>
      )}

      {entries.length === 0 && (
        <div className="rounded-xl border-2 border-dashed border-line p-8 text-center">
          <Wheat className="mx-auto mb-3 size-10 text-ink-faint" />
          <p className="text-sm font-medium text-ink-muted">No entries yet</p>
          <p className="mt-1 text-xs text-ink-faint">Search members or add visitors to start recording harvest contributions</p>
        </div>
      )}
    </Card>
  );
}

/* ────── Contributions List ────── */

function ContributionsList({ contributions, canWrite }: { contributions: HarvestContributionRow[]; canWrite: boolean }) {
  const pg_contributions = usePagedList(contributions, 25, contributions.length);
  const router = useRouter();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [editAmount, setEditAmount] = useState("");
  const [editName, setEditName] = useState("");
  const [editEnvelopes, setEditEnvelopes] = useState("");
  const [pending, startTransition] = useTransition();
  const { toast } = useFeedback();

  const startEdit = (c: HarvestContributionRow) => {
    setEditingId(c.id);
    setEditAmount(String(c.amount));
    setEditName(c.donorName);
    setEditEnvelopes(c.envelopeCount ? String(c.envelopeCount) : "");
    setDeletingId(null);
  };

  const cancelEdit = () => { setEditingId(null); setEditAmount(""); setEditName(""); };

  const saveEdit = (c: HarvestContributionRow) => {
    const id = c.id;
    startTransition(async () => {
      const fd = new FormData();
      fd.set("amount", editAmount);
      fd.set("donorName", editName);
      if (c.donorType === "anonymous") fd.set("envelopeCount", editEnvelopes);
      const res = await editHarvestContribution(id, fd);
      if (!res.ok) toast(res.error ?? "Failed to update", "error");
      else { toast("Contribution updated", "success"); cancelEdit(); router.refresh(); }
    });
  };

  const handleDelete = (id: string) => {
    if (!confirmBinDelete("Delete this contribution?")) return;
    startTransition(async () => {
      const res = await deleteHarvestContribution(id);
      if (!res.ok) toast(res.error ?? "Failed to delete", "error");
      else toast(BIN_TOAST, "success");
      setDeletingId(null);
      router.refresh();
    });
  };

  if (contributions.length === 0) {
    return (
      <Card className="p-10 text-center">
        <Wheat className="mx-auto mb-3 size-10 text-ink-faint" />
        <p className="text-sm text-ink-muted">No contributions recorded yet.</p>
      </Card>
    );
  }

  return (
    <Card className="overflow-hidden">
      <div className="flex items-center justify-between border-b border-line p-5">
        <h3 className="font-display text-lg font-semibold">All contributions</h3>
        <Badge variant="outline">{contributions.length} total</Badge>
      </div>
      <div className="divide-y divide-line-soft">
        {pg_contributions.slice.map((c) => {
          const Icon = methodIcon[c.method] ?? Banknote;
          const isEditing = editingId === c.id;
          const isDeleting = deletingId === c.id;

          if (isEditing) {
            return (
              <div key={c.id} className="flex items-center gap-3 bg-primary/5 px-5 py-3">
                <ContributionAvatar c={c} />
                <div className="min-w-0 flex-1">
                  <input
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    className="w-full rounded-lg border border-line bg-surface px-3 py-1.5 text-sm font-medium outline-none focus:border-primary/50 focus:ring-2 focus:ring-primary/25"
                    placeholder="Donor name"
                  />
                  {c.donorType === "anonymous" && (
                    <input
                      type="number" inputMode="numeric"
                      min="1"
                      step="1"
                      value={editEnvelopes}
                      onChange={(e) => setEditEnvelopes(e.target.value)}
                      placeholder="Envelopes (optional)"
                      className="mt-1.5 w-40 rounded-lg border border-line bg-surface px-3 py-1.5 text-xs outline-none focus:border-primary/50"
                    />
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <div className="relative">
                    <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-xs text-ink-faint">GHS</span>
                    <input
                      type="number" inputMode="decimal"
                      min="0.01"
                      step="0.01"
                      value={editAmount}
                      onChange={(e) => setEditAmount(e.target.value)}
                      className="w-28 rounded-lg border border-line bg-surface py-1.5 pl-10 pr-3 text-right text-sm font-medium outline-none focus:border-primary/50 focus:ring-2 focus:ring-primary/25"
                    />
                  </div>
                  <button onClick={() => saveEdit(c)} disabled={pending}
                    className="grid size-8 place-items-center rounded-lg text-success hover:bg-success/10">
                    {pending ? <div className="size-4 animate-spin rounded-full border-2 border-success border-t-transparent" /> : <Check className="size-4" />}
                  </button>
                  <button onClick={cancelEdit}
                    className="grid size-8 place-items-center rounded-lg text-ink-faint hover:bg-surface-2">
                    <X className="size-4" />
                  </button>
                </div>
              </div>
            );
          }

          return (
            <div key={c.id} className="flex items-center gap-3 px-5 py-3">
              <ContributionAvatar c={c} />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-medium">{c.donorName}</span>
                  <DonorBadge type={c.donorType} />
                  {c.fromPledge && <Badge variant="info" className="text-[10px]">Pledge payment</Badge>}
                </div>
                <div className="flex flex-wrap items-center gap-1.5 text-xs text-ink-faint">
                  <Icon className="size-3" /> {c.method} · {formatDate(c.date)}
                  {c.envelopeCount ? <> · {c.envelopeCount} envelope{c.envelopeCount === 1 ? "" : "s"}</> : null}
                </div>
                {c.note && <div className="mt-0.5 text-xs italic text-ink-faint">{c.note}</div>}
              </div>
              <div className="flex items-center gap-2">
                <div className="text-right">
                  <div className="text-sm font-semibold text-success">{formatCurrency(c.amount, { decimals: true })}</div>
                  {c.receiptSent && <div className="flex items-center gap-1 text-xs text-success"><CheckCircle2 className="size-3" /> Sent</div>}
                </div>
                {c.fromPledge && <Link href="/app/pledges" className="text-xs font-semibold text-primary hover:underline">Pledges</Link>}
                {canWrite && !c.fromPledge && !isDeleting && (
                  <div className="flex items-center gap-1">
                    <button onClick={() => startEdit(c)} title="Edit contribution"
                      className="grid size-7 place-items-center rounded-lg text-ink-faint hover:bg-primary/10 hover:text-primary">
                      <Pencil className="size-3.5" />
                    </button>
                    <button onClick={() => { setDeletingId(c.id); setEditingId(null); }} title="Delete contribution"
                      className="grid size-7 place-items-center rounded-lg text-ink-faint hover:bg-danger/10 hover:text-danger">
                      <Trash2 className="size-3.5" />
                    </button>
                  </div>
                )}
                {canWrite && isDeleting && (
                  <div className="flex items-center gap-1">
                    <span className="text-xs text-danger">Delete?</span>
                    <button onClick={() => handleDelete(c.id)} disabled={pending}
                      className="grid size-7 place-items-center rounded-lg text-danger hover:bg-danger/10">
                      {pending ? <div className="size-3.5 animate-spin rounded-full border-2 border-danger border-t-transparent" /> : <Check className="size-3.5" />}
                    </button>
                    <button onClick={() => setDeletingId(null)}
                      className="grid size-7 place-items-center rounded-lg text-ink-faint hover:bg-surface-2">
                      <X className="size-3.5" />
                    </button>
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>
      {pg_contributions.pager}
    </Card>
  );
}

function DonorBadge({ type }: { type: string }) {
  if (type === "anonymous") return <Badge variant="default" className="text-[10px]">Counted total</Badge>;
  return (
    <Badge variant={type === "member" ? "success" : "warning"} className="text-[10px]">
      {type === "member" ? "Member" : "Visitor"}
    </Badge>
  );
}

function ContributionAvatar({ c }: { c: Pick<HarvestContributionRow, "donorType" | "donorName" | "photoUrl"> }) {
  if (c.donorType === "anonymous") {
    return (
      <span className="grid size-8 shrink-0 place-items-center rounded-full bg-primary/10 text-primary-bright">
        <Mail className="size-4" />
      </span>
    );
  }
  return <Avatar name={c.donorName} src={c.photoUrl ?? undefined} size="sm" />;
}

/* ────── Harvest Report ────── */

function HarvestReport({
  contributions, totalRaised, contributorCount, memberCount, visitorCount, anonymousTotal, envelopeCount, harvest, year,
}: {
  contributions: HarvestContributionRow[];
  totalRaised: number;
  contributorCount: number;
  memberCount: number;
  visitorCount: number;
  anonymousTotal: number;
  envelopeCount: number;
  harvest: HarvestData["harvest"];
  year: number;
}) {
  const byDonor = new Map<string, { name: string; type: string; total: number; count: number; envelopes: number }>();
  for (const c of contributions) {
    const key = c.donorType === "anonymous" ? `anon:${c.donorName}` : c.personId ?? c.donorName;
    const existing = byDonor.get(key);
    if (existing) { existing.total += c.amount; existing.count++; existing.envelopes += c.envelopeCount ?? 0; }
    else byDonor.set(key, { name: c.donorName, type: c.donorType, total: c.amount, count: 1, envelopes: c.envelopeCount ?? 0 });
  }
  // Average per giver: named contributions plus counted envelopes. Totals
  // entered without an envelope count can't be split, so they're left out.
  const uncountedTotal = contributions.filter((c) => c.donorType === "anonymous" && !c.envelopeCount).reduce((s, c) => s + c.amount, 0);
  const avg = contributorCount ? (totalRaised - uncountedTotal) / contributorCount : 0;
  const donorList = [...byDonor.values()].sort((a, b) => b.total - a.total);

  const memberTotal = contributions.filter((c) => c.donorType === "member").reduce((s, c) => s + c.amount, 0);
  const visitorTotal = contributions.filter((c) => c.donorType === "visitor").reduce((s, c) => s + c.amount, 0);

  const pg_donorList = usePagedList(donorList, 25, donorList.length);
  return (
    <div className="space-y-4">
      <Card className="p-6">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="font-display text-lg font-semibold">{harvest?.title ?? "Harvest"} Report - {year}</h3>
            <p className="text-sm text-ink-muted">{contributorCount} contributors · {formatCurrency(totalRaised)} raised</p>
          </div>
          <a href={`/api/export/harvest?year=${year}`}>
            <Button variant="secondary" size="sm"><Download className="size-4" /> Export Excel</Button>
          </a>
        </div>

        <div className={cn("mt-5 grid gap-4 sm:grid-cols-2", anonymousTotal > 0 ? "lg:grid-cols-5" : "lg:grid-cols-4")}>
          <div className="rounded-xl border border-line bg-surface-2/50 p-4 text-center">
            <div className="text-sm text-ink-muted">Total raised</div>
            <div className="mt-1 font-display text-2xl font-bold text-success">{formatCurrency(totalRaised, { decimals: true })}</div>
          </div>
          <div className="rounded-xl border border-line bg-surface-2/50 p-4 text-center">
            <div className="text-sm text-ink-muted">From members</div>
            <div className="mt-1 font-display text-2xl font-bold">{formatCurrency(memberTotal, { decimals: true })}</div>
          </div>
          <div className="rounded-xl border border-line bg-surface-2/50 p-4 text-center">
            <div className="text-sm text-ink-muted">From visitors</div>
            <div className="mt-1 font-display text-2xl font-bold">{formatCurrency(visitorTotal, { decimals: true })}</div>
          </div>
          {anonymousTotal > 0 && (
            <div className="rounded-xl border border-line bg-surface-2/50 p-4 text-center">
              <div className="text-sm text-ink-muted">{envelopeCount > 0 ? `Envelopes (${envelopeCount})` : "Counted totals"}</div>
              <div className="mt-1 font-display text-2xl font-bold">{formatCurrency(anonymousTotal, { decimals: true })}</div>
            </div>
          )}
          <div className="rounded-xl border border-line bg-surface-2/50 p-4 text-center">
            <div className="text-sm text-ink-muted">{harvest?.goal ? "Goal progress" : "Avg contribution"}</div>
            <div className="mt-1 font-display text-2xl font-bold">
              {harvest?.goal ? `${Math.round((totalRaised / harvest.goal) * 100)}%` : formatCurrency(Math.round(avg))}
            </div>
          </div>
        </div>
      </Card>

      {/* Top contributors */}
      {donorList.length > 0 && (
        <Card className="overflow-hidden">
          <div className="border-b border-line p-5">
            <h3 className="font-display text-lg font-semibold">Contributor summary</h3>
            <p className="text-sm text-ink-muted">Ranked by total contribution</p>
          </div>
          <div className="divide-y divide-line-soft">
            {pg_donorList.slice.map((d, i) => (
              <div key={i} className="flex items-center gap-3 px-5 py-3">
                <span className="grid size-7 place-items-center rounded-full bg-surface-2 text-xs font-semibold text-ink-faint">{i + 1}</span>
                <ContributionAvatar c={{ donorType: d.type, donorName: d.name, photoUrl: null }} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-medium">{d.name}</span>
                    <DonorBadge type={d.type} />
                  </div>
                  <div className="text-xs text-ink-faint">
                    {d.type === "anonymous"
                      ? `${d.count} ${d.count === 1 ? "count" : "counts"}${d.envelopes ? ` · ${d.envelopes} envelopes` : ""}`
                      : `${d.count} ${d.count === 1 ? "contribution" : "contributions"}`}
                  </div>
                </div>
                <div className="font-display font-semibold text-success">{formatCurrency(d.total, { decimals: true })}</div>
              </div>
            ))}
          </div>
        </Card>
      )}
      {pg_donorList.pager}
    </div>
  );
}
