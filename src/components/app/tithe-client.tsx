"use client";

import { usePagedList } from "@/components/ui/list-pager";
import { useState, useMemo, useEffect, useId, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  Search, Plus, Trash2, Send, ChevronDown, ChevronRight,
  Download, Calendar, Smartphone, CreditCard, Banknote,
  CheckCircle2, AlertCircle, Users, Receipt, Landmark, UserPlus, Loader2,
} from "lucide-react";
import { Card } from "@/components/ui/card";
import { Modal } from "@/components/ui/modal";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Avatar } from "@/components/ui/avatar";
import { StatCard } from "@/components/app/stat-card";
import { useFeedback } from "@/components/ui/feedback";
import { PastDateHint } from "@/components/app/past-date-hint";
import { isPastDate } from "@/lib/past-records/shared";
import { recordTitheBatch, recordGivingBatch, addGivingVisitor, saveTitheTemplate, type TitheEntry } from "@/app/actions/giving";
import { AccountSelect, type AccountOption } from "@/components/app/account-select";
import { CollectionForm } from "@/components/app/collection-form";
import { useServicePicker } from "@/components/app/service-picker";
import { Pencil, MessageSquare, X } from "lucide-react";
import { Input, Label } from "@/components/ui/input";
import { PhoneInput } from "@/components/ui/phone-input";
import { isValidPhone, phoneValidityMessage } from "@/lib/phone";
import { formatCurrency } from "@/config/brand";
import { formatDate, cn } from "@/lib/utils";
import type { WeekGroup } from "@/lib/data/giving";
import { searchPickerPeople } from "@/app/actions/lists";

/** A member or visitor offered by the server-side search in the recorder. */
type TitheMember = { id: string; name: string; phone: string | null; memberId: string | null; photoUrl: string | null; isVisitor: boolean };

import { matchesPerson } from "@/lib/search";
const methods = ["MTN MoMo", "Telecel Cash", "AirtelTigo", "Card", "Bank", "Cash"] as const;
const methodIcon: Record<string, typeof Smartphone> = {
  "MTN MoMo": Smartphone, "Telecel Cash": Smartphone, AirtelTigo: Smartphone, Card: CreditCard, Bank: Landmark, Cash: Banknote,
};

/** `key` tells rows apart; a guest (not on the church's list) has no personId. */
type LocalEntry = { key: string; personId: string | null; name: string; amount: string; method: string; phone: string | null; photoUrl: string | null; isVisitor: boolean };

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

const FUND_TYPES = [
  { key: "tithes", label: "Tithes" },
  { key: "offertory", label: "Offertory" },
  { key: "custom", label: "Custom" },
] as const;

const DEFAULT_TITHE_TEMPLATE = "Dear {name}, your Tithe of GHS {amount} has been received by {church}. God Bless You for paying your Tithes to the Lord. Malachi 3:10 Shalom!";

export function TitheClient({
  weeks,
  monthTotal,
  monthLabel,
  year,
  month,
  accounts = [],
  canWrite,
  titheTemplate,
  customFunds = [],
}: {
  weeks: WeekGroup[];
  monthTotal: number;
  monthLabel: string;
  year: number;
  month: number;
  accounts?: AccountOption[];
  canWrite: boolean;
  titheTemplate?: string | null;
  customFunds?: string[];
}) {
  const [tab, setTab] = useState<"record" | "records" | "report">("records");
  const [fundType, setFundType] = useState<string>("tithes");
  const [customFund, setCustomFund] = useState("");
  const [showTemplateEditor, setShowTemplateEditor] = useState(false);


  const router = useRouter();
  const [templateText, setTemplateText] = useState(titheTemplate || DEFAULT_TITHE_TEMPLATE);
  const [savingTemplate, startTemplateSave] = useTransition();
  const { toast } = useFeedback();

  // "Record tithes" at the top of the Giving page (or the phone's Record giving button) opens the recorder as a pop-up,
  // so nobody has to scroll down to find it.
  const [tithePopup, setTithePopup] = useState(false);
  useEffect(() => {
    const open = () => setTithePopup(true);
    window.addEventListener("whq:record-tithes", open);
    return () => window.removeEventListener("whq:record-tithes", open);
  }, []);

  const activeFundName = fundType === "tithes" ? "Tithes"
    : fundType === "offertory" ? "Offertory"
    : customFund || "Custom";

  const handleSaveTemplate = () => {
    const fd = new FormData();
    fd.set("template", templateText);
    startTemplateSave(async () => {
      const result = await saveTitheTemplate(fd);
      if (result?.ok) {
        toast("Tithe message template saved", "success");
        setShowTemplateEditor(false);
      } else {
        toast(result?.error ?? "Failed to save", "error");
      }
    });
  };

  return (
    <div id="tithes-records" className="scroll-mt-20 space-y-5">
      {/* The month follows the month picked at the top of the page. */}
      <div>
        <h2 className="font-display text-xl font-bold">Tithes &amp; records</h2>
        <p className="text-sm text-ink-muted">Record tithes and see the weekly records and report for <b className="text-ink">{monthLabel}</b>. Change the month at the top of the page.</p>
      </div>

      {/* Stats */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Month total" value={monthTotal} prefix="₵" icon={Receipt} />
        <StatCard label="Tithe payers" value={weeks.reduce((s, w) => s + w.records.length, 0)} icon={Users} />
        <StatCard
          label="Weeks recorded"
          value={weeks.filter((w) => w.records.length > 0).length}
          suffix={` / ${weeks.length}`}
          icon={Calendar}
        />
        <StatCard
          label="Avg per payer"
          value={(() => { const count = weeks.reduce((s, w) => s + w.records.length, 0); return count ? Math.round(monthTotal / count) : 0; })()}
          prefix="₵"
          icon={Banknote}
        />
      </div>

      {/* Tabs */}
      <div className="flex gap-1 rounded-xl bg-surface-2 p-1">
        {(canWrite ? [
          { id: "record" as const, label: "Record giving", icon: Plus },
          { id: "records" as const, label: "Weekly records", icon: Calendar },
          { id: "report" as const, label: "Monthly report", icon: Download },
        ] : [
          { id: "records" as const, label: "Weekly records", icon: Calendar },
          { id: "report" as const, label: "Monthly report", icon: Download },
        ]).map((t) => (
          <button
            key={t.id}
            onClick={() => setTab(t.id)}
            className={cn(
              "flex min-w-0 flex-1 items-center justify-center gap-1.5 rounded-lg px-2 py-2.5 text-xs font-medium transition-colors sm:gap-2 sm:px-4 sm:text-sm",
              tab === t.id ? "bg-surface text-ink shadow-sm" : "text-ink-muted hover:text-ink",
            )}
          >
            <t.icon className="hidden size-4 shrink-0 sm:block" /> <span className="truncate">{t.label}</span>
          </button>
        ))}
      </div>

      {/* Fund type selector (visible in record mode) */}
      {tab === "record" && canWrite && (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-2">
            {FUND_TYPES.map((f) => (
              <button
                key={f.key}
                onClick={() => setFundType(f.key)}
                className={cn(
                  "rounded-full border px-4 py-2 text-sm font-medium transition",
                  fundType === f.key
                    ? "border-primary bg-primary/10 text-ink shadow-sm scale-[1.02]"
                    : "border-line text-ink-muted hover:bg-surface-2 hover:scale-[1.01]",
                )}
              >
                {f.label}
              </button>
            ))}
          </div>
          {fundType === "custom" && (
            <div className="space-y-2">
              <div className="flex items-center gap-2">
                <Label htmlFor="customFund" className="text-sm whitespace-nowrap">Fund name:</Label>
                <Input
                  id="customFund"
                  list="custom-fund-list"
                  value={customFund}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) => setCustomFund(e.target.value)}
                  placeholder="e.g. Building Fund, Missions…"
                  className="max-w-xs"
                />
                <datalist id="custom-fund-list">
                  {customFunds.map((f) => <option key={f} value={f} />)}
                </datalist>
              </div>
              {customFunds.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-xs text-ink-faint">Reuse:</span>
                  {customFunds.map((f) => (
                    <button
                      key={f}
                      type="button"
                      onClick={() => setCustomFund(f)}
                      className={cn(
                        "rounded-full border px-2.5 py-1 text-xs font-medium transition-colors",
                        customFund === f ? "border-primary bg-primary/10 text-primary-bright" : "border-line text-ink-muted hover:bg-surface-2",
                      )}
                    >
                      {f}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Tithe message template editor */}
      {tab === "record" && canWrite && fundType === "tithes" && (
        <div>
          <button
            onClick={() => setShowTemplateEditor(!showTemplateEditor)}
            className="flex items-center gap-2 text-sm font-medium text-primary hover:text-primary/80 transition-colors"
          >
            <MessageSquare className="size-4" />
            {showTemplateEditor ? "Hide" : "Edit"} tithe receipt message
          </button>
          {showTemplateEditor && (
            <Card className="mt-3 p-4 space-y-3">
              <div>
                <Label className="text-sm font-medium">SMS receipt template</Label>
                <p className="text-xs text-ink-faint mt-0.5">
                  Use {"{name}"}, {"{amount}"}, and {"{church}"} as placeholders.
                </p>
              </div>
              <textarea
                value={templateText}
                onChange={(e) => setTemplateText(e.target.value)}
                rows={3}
                className="w-full rounded-xl border border-line bg-surface px-4 py-3 text-sm outline-none focus:border-primary/50 focus:ring-2 focus:ring-primary/25 resize-none"
              />
              <div className="flex items-center gap-2">
                <Button size="sm" onClick={handleSaveTemplate} disabled={savingTemplate}>
                  {savingTemplate ? "Saving…" : "Save template"}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => { setTemplateText(DEFAULT_TITHE_TEMPLATE); }}>
                  Reset to default
                </Button>
              </div>
            </Card>
          )}
        </div>
      )}

      {tab === "record" && canWrite && <BatchRecorder key={fundType} fundType={fundType} activeFundName={activeFundName} accounts={accounts} />}
      {tithePopup && canWrite && (
        <Modal open wide onClose={() => setTithePopup(false)} title="Record tithes" description={`Pick members or visitors, enter each amount, and they get an SMS receipt. Recorded for ${monthLabel}.`}>
          <BatchRecorder fundType="tithes" activeFundName="Tithes" accounts={accounts} bare onDone={() => setTithePopup(false)} />
        </Modal>
      )}
      {tab === "records" && <WeeklyRecords weeks={weeks} />}
      {tab === "report" && <MonthlyReport weeks={weeks} monthLabel={monthLabel} monthTotal={monthTotal} year={year} month={month} />}
    </div>
  );
}

/* ────── Batch Recorder ────── */

function BatchRecorder({ fundType, activeFundName, accounts, bare = false, onDone }: { fundType: string; activeFundName: string; accounts: AccountOption[]; bare?: boolean; onDone?: () => void }) {
  const router = useRouter();
  const vid = useId();
  const [entries, setEntries] = useState<LocalEntry[]>([]);
  const [search, setSearch] = useState("");
  const [method, setMethod] = useState<string>("Cash");
  const [showList, setShowList] = useState(false);
  const [pending, startTransition] = useTransition();
  const { toast, showBusy, hideBusy } = useFeedback();
  const defaultAccountId = accounts.find((a) => a.isDefault)?.id ?? accounts[0]?.id ?? "";
  // Cash defaults to "Not banked yet": it is counted on the day and banked later.
  const [accountId, setAccountId] = useState("none");
  // Offertory & other collective funds are usually banked as one total, not
  // per member. Tithes stay per-member (each person gets a receipt).
  const [lumpMode, setLumpMode] = useState(fundType !== "tithes");
  // When it was received and at which service, so Service income can show it next to that service.
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  // Catching up on old tithes: no receipt texts unless they ask for them.
  const oldDate = isPastDate(date, new Date().toISOString().slice(0, 10), 7);
  const [textOld, setTextOld] = useState(false);
  const sendReceipts = !oldDate || textOld;
  const service = useServicePicker(date, { id: `batch-service-${fundType}` });

  // Members are looked up on the server as you type (after a 300ms pause), so none are loaded with the page.
  const [filtered, setFiltered] = useState<TitheMember[]>([]);
  const [looking, setLooking] = useState(false);
  useEffect(() => {
    if (!showList) return;
    let live = true;
    setLooking(true);
    const t = setTimeout(() => {
      searchPickerPeople("giving", search.trim(), { who: "activeOrVisitor" })
        .then((res) => { if (live) setFiltered(res.map((o) => ({ id: o.value, name: o.label, phone: o.phone ?? null, memberId: o.memberId ?? null, photoUrl: o.photoUrl ?? null, isVisitor: !!o.isVisitor }))); })
        .catch(() => { if (live) setFiltered([]); })
        .finally(() => { if (live) setLooking(false); });
    }, search ? 300 : 0);
    return () => { live = false; clearTimeout(t); };
  }, [search, showList]);

  // Someone who is not on the list: recorded by name only, unless they ask for the person to be saved as a visitor.
  const [visitor, setVisitor] = useState<{ firstName: string; lastName: string; phone: string; save: boolean } | null>(null);
  const [addingVisitor, setAddingVisitor] = useState(false);
  const openVisitor = () => {
    // What was typed in the search box is usually the name (or the number) of the person who was not found.
    const typed = search.trim();
    const isNumber = /^[+\d][\d\s\-()]*$/.test(typed);
    const [first = "", ...rest] = isNumber ? [] : typed.split(/\s+/);
    setVisitor({ firstName: first, lastName: rest.join(" "), phone: isNumber ? typed : "", save: false });
    setShowList(false);
  };
  const saveVisitor = async () => {
    if (!visitor || addingVisitor) return;
    if (!visitor.firstName.trim()) { toast("Type the person's first name", "error"); return; }
    if (visitor.phone && !isValidPhone(visitor.phone)) { toast(phoneValidityMessage(visitor.phone), "error"); return; }
    if (!visitor.save) {
      const name = `${visitor.firstName.trim()} ${visitor.lastName.trim()}`.trim();
      setEntries((prev) => [...prev, { key: `guest-${Date.now()}`, personId: null, name, amount: "", method, phone: visitor.phone || null, photoUrl: null, isVisitor: false }]);
      setVisitor(null);
      setSearch("");
      return;
    }
    setAddingVisitor(true);
    try {
      const res = await addGivingVisitor({ firstName: visitor.firstName, lastName: visitor.lastName, phone: visitor.phone, date });
      if (!res.ok) { toast(res.error, "error"); return; }
      setVisitor(null);
      if (res.existing) toast(`${res.person.name} is already on your list, so we used that record`, "success");
      addEntry({ ...res.person, memberId: null });
    } catch {
      toast("Could not add the visitor. Please try again.", "error");
    } finally {
      setAddingVisitor(false);
    }
  };

  const addEntry = (member: TitheMember) => {
    if (entries.some((e) => e.personId === member.id)) {
      toast("Already added", "error");
      return;
    }
    setEntries((prev) => [...prev, {
      key: member.id,
      personId: member.id,
      name: member.name,
      amount: "",
      method,
      phone: member.phone,
      photoUrl: member.photoUrl ?? null,
      isVisitor: member.isVisitor,
    }]);
    setSearch("");
    setShowList(false);
  };

  const updateAmount = (idx: number, val: string) => {
    setEntries((prev) => prev.map((e, i) => i === idx ? { ...e, amount: val } : e));
  };

  const updateMethod = (idx: number, val: string) => {
    setEntries((prev) => prev.map((e, i) => i === idx ? { ...e, method: val } : e));
  };

  const removeEntry = (idx: number) => {
    setEntries((prev) => prev.filter((_, i) => i !== idx));
  };

  const totalAmount = entries.reduce((s, e) => s + (Number(e.amount) || 0), 0);
  const validEntries = entries.filter((e) => Number(e.amount) > 0);

  const handleSubmit = () => {
    if (!validEntries.length) { toast("Add at least one entry with an amount", "error"); return; }
    const isTithe = fundType === "tithes";
    showBusy(isTithe ? (sendReceipts ? "Recording tithes & sending receipts…" : "Recording tithes…") : `Recording ${activeFundName}…`);
    startTransition(async () => {
      const batch: TitheEntry[] = validEntries.map((e) => ({
        ...(e.personId ? { personId: e.personId } : { guest: { name: e.name, phone: e.phone } }),
        amount: Number(e.amount),
        method: e.method,
        accountId: accountId || null,
      }));
      const opts = { date, service: service.pick, sendReceipts };
      const result = isTithe
        ? await recordTitheBatch(batch, opts)
        : await recordGivingBatch(activeFundName, batch, opts);
      hideBusy();
      if (result.ok) {
        service.remember();
        const msg = isTithe
          ? `${result.recorded} tithe(s) recorded, ${"smsSent" in result ? result.smsSent : 0} receipt(s) sent${"insufficientCredits" in result && result.insufficientCredits ? " (SMS credits ran out)" : ""}`
          : `${result.recorded} ${activeFundName} record(s) saved`;
        toast(msg, ("insufficientCredits" in result && result.insufficientCredits) ? "error" : "success");
        setEntries([]);
        router.refresh();
        onDone?.();
      } else {
        toast(result.error ?? "Failed to record", "error");
      }
    });
  };

  // ── Lump-sum mode: record the whole collection as one deposit ──
  if (lumpMode && fundType !== "tithes") {
    return (
      <LumpSumRecorder
        fundName={activeFundName}
        accounts={accounts}
        onSwitchToMembers={() => setLumpMode(false)}
      />
    );
  }

  return (
    <Card className={bare ? "border-0 bg-transparent p-0 shadow-none" : "p-4 sm:p-6"}>
      <div className={cn("mb-5 flex flex-wrap items-center justify-between gap-3", bare && "hidden")}>
        <div>
          <h3 className="font-display text-lg font-semibold">Record {activeFundName}</h3>
          <p className="text-sm text-ink-muted">
            {fundType === "tithes"
              ? "Select members or visitors, enter amounts, then send receipts via SMS."
              : `Record ${activeFundName} per person below.`}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {fundType !== "tithes" && (
            <button type="button" onClick={() => setLumpMode(true)}
              className="rounded-lg border border-line px-2.5 py-1.5 text-xs font-medium text-ink-muted hover:bg-surface-2">
              Record as one total
            </button>
          )}
          <Badge variant="outline">{entries.length} {entries.length === 1 ? "entry" : "entries"}</Badge>
        </div>
      </div>

      {/* Date and service */}
      <div className="mb-4 grid gap-3 sm:grid-cols-2">
        <div><Label htmlFor={`batch-date-${fundType}`}>Date</Label><Input id={`batch-date-${fundType}`} type="date" value={date} onChange={(e) => setDate(e.target.value)} /><PastDateHint date={date} /></div>
        {service.field}
      </div>

      {fundType === "tithes" && oldDate && (
        <label className="mb-4 flex cursor-pointer items-start gap-2.5 rounded-xl border border-line bg-surface-2 p-3 text-sm">
          <input type="checkbox" className="mt-0.5 accent-[var(--color-primary)]" checked={textOld} onChange={(e) => setTextOld(e.target.checked)} />
          <span><span className="font-medium text-ink">Text each person a receipt</span><span className="block text-xs text-ink-muted">Off because this date is more than a week ago. Turning it on uses SMS credits.</span></span>
        </label>
      )}

      {/* Default method */}
      <div className="mb-4">
        <label className="mb-1.5 block text-sm font-medium text-ink-muted">Default payment method</label>
        <div className="flex flex-wrap gap-2">
          {methods.map((m) => {
            const Icon = methodIcon[m];
            return (
              <button key={m} type="button" onClick={() => { setMethod(m); setAccountId(m === "Cash" ? "none" : defaultAccountId); }}
                className={cn("flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium transition-colors",
                  method === m ? "border-primary/50 bg-primary/10 text-ink" : "border-line text-ink-muted hover:bg-surface-2")}>
                <Icon className="size-3.5" /> {m}
              </button>
            );
          })}
        </div>
      </div>

      {/* Member and visitor search */}
      <div className="mb-4 flex flex-col gap-2 sm:flex-row">
      <div className="relative min-w-0 flex-1" data-arrow-list>
        <div className="flex items-center gap-2 rounded-xl border border-line bg-surface px-3.5 py-2.5 focus-within:border-primary/60 focus-within:ring-2 focus-within:ring-primary/30">
          <Search className="size-4 text-ink-faint" />
          <input
            value={search}
            onChange={(e) => { setSearch(e.target.value); setShowList(true); }}
            onFocus={() => setShowList(true)}
            placeholder="Search by name, phone or member ID…"
            aria-label="Search members and visitors by name, phone or member ID"
            className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-ink-faint"
          />
        </div>
        {showList && (
          <>
            <div className="fixed inset-0 z-10" onClick={() => setShowList(false)} />
            <div className="absolute left-0 right-0 top-full z-20 mt-1 max-h-60 overflow-y-auto overscroll-contain rounded-xl border border-line bg-surface shadow-xl">
              {filtered.length === 0 ? (
                <div className="p-4 text-center text-sm text-ink-faint">
                  {looking ? "Searching…" : (
                    <>
                      <p>Nobody found</p>
                      <Button type="button" size="sm" variant="secondary" className="mt-2 max-w-full" onClick={openVisitor}><UserPlus /> Not on the list? Add them</Button>
                    </>
                  )}
                </div>
              ) : filtered.map((m) => (
                <button
                  key={m.id}
                  onClick={() => addEntry(m)}
                  disabled={entries.some((e) => e.personId === m.id)}
                  className={cn(
                    "flex w-full items-center gap-3 px-4 py-2.5 text-left text-sm transition-colors hover:bg-surface-2",
                    entries.some((e) => e.personId === m.id) && "opacity-40",
                  )}
                >
                  <Avatar name={m.name} src={m.photoUrl ?? undefined} size="sm" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 font-medium"><span className="truncate">{m.name}</span>{m.isVisitor && <Badge variant="warning">Visitor</Badge>}</div>
                    {m.phone && <div className="text-xs text-ink-faint">{m.phone}</div>}
                  </div>
                  {entries.some((e) => e.personId === m.id) ? (
                    <CheckCircle2 className="size-4 text-success" />
                  ) : (
                    <Plus className="size-4 text-ink-faint" />
                  )}
                </button>
              ))}
            </div>
          </>
        )}
      </div>
        <Button type="button" variant="secondary" onClick={openVisitor} disabled={!!visitor}><UserPlus /> Not on the list</Button>
      </div>

      {/* Someone not on the list */}
      {visitor && (
        <div className="mb-4 rounded-xl border border-primary/20 bg-primary/5 p-4" onKeyDown={(e) => { if (e.key === "Enter" && e.target instanceof HTMLInputElement) { e.preventDefault(); saveVisitor(); } }}>
          <h4 className="text-sm font-semibold">Someone not on your list</h4>
          <p className="mb-3 mt-0.5 text-xs text-ink-muted">For example, a relative who brought their tithe here. Only the giving is recorded, they are not registered.</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <div><Label htmlFor={`${vid}-first`}>First name</Label><Input id={`${vid}-first`} autoFocus value={visitor.firstName} onChange={(e) => setVisitor((v) => v && { ...v, firstName: e.target.value })} placeholder="Kwame" /></div>
            <div><Label htmlFor={`${vid}-last`}>Last name (optional)</Label><Input id={`${vid}-last`} value={visitor.lastName} onChange={(e) => setVisitor((v) => v && { ...v, lastName: e.target.value })} placeholder="Mensah" /></div>
            <div className="sm:col-span-2"><Label htmlFor={`${vid}-phone`}>{fundType === "tithes" ? "Phone (for the receipt)" : "Phone (optional)"}</Label><PhoneInput id={`${vid}-phone`} value={visitor.phone} onChange={(phone) => setVisitor((v) => v && { ...v, phone })} /></div>
          </div>
          <label className="mt-3 flex cursor-pointer items-start gap-2.5 text-sm">
            <input type="checkbox" className="mt-0.5 accent-[var(--color-primary)]" checked={visitor.save} onChange={(e) => setVisitor({ ...visitor, save: e.target.checked })} />
            <span><span className="font-medium text-ink">Also save them as a visitor</span><span className="block text-xs text-ink-muted">Adds them to Visitors with a follow-up task.</span></span>
          </label>
          <div className="mt-3 flex gap-2">
            <Button type="button" size="sm" onClick={saveVisitor} disabled={addingVisitor}>{addingVisitor ? <><Loader2 className="animate-spin" /> Saving visitor…</> : "Add to list"}</Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setVisitor(null)} disabled={addingVisitor}>Cancel</Button>
          </div>
        </div>
      )}

      {/* Entries list */}
      {entries.length > 0 && (
        <div className="mb-4 space-y-2">
          {entries.map((entry, idx) => {
            const Icon = methodIcon[entry.method] ?? Banknote;
            return (
              <div key={entry.key} className="flex flex-wrap items-center gap-3 rounded-xl border border-line bg-surface-2/50 px-3 py-3 sm:flex-nowrap sm:px-4">
                <Avatar name={entry.name} src={entry.photoUrl ?? undefined} size="sm" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 text-sm font-medium"><span className="truncate">{entry.name}</span>{entry.isVisitor && <Badge variant="warning">Visitor</Badge>}{!entry.personId && <Badge>Guest</Badge>}</div>
                  {entry.phone && <div className="text-xs text-ink-faint">{entry.phone}</div>}
                </div>
                <div className="flex w-full items-center gap-2 sm:w-auto">
                  <div className="relative min-w-0 flex-1 sm:flex-none">
                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs text-ink-faint">₵</span>
                    <input
                      type="number"
                      min="1"
                      step="0.01"
                      value={entry.amount}
                      onChange={(e) => updateAmount(idx, e.target.value)}
                      placeholder="0.00"
                      inputMode="decimal"
                      aria-label={`Amount for ${entry.name}`}
                      className="w-full rounded-lg border border-line bg-surface py-2 pl-7 pr-3 text-right sm:w-28 text-sm font-medium outline-none focus:border-primary/50 focus:ring-2 focus:ring-primary/25"
                    />
                  </div>
                  <select
                    value={entry.method}
                    onChange={(e) => updateMethod(idx, e.target.value)}
                    className="rounded-lg border border-line bg-surface px-2 py-2 text-xs outline-none"
                  >
                    {methods.map((m) => <option key={m} value={m}>{m}</option>)}
                  </select>
                  <button onClick={() => removeEntry(idx)} aria-label={`Remove ${entry.name}`} className="grid size-8 shrink-0 place-items-center rounded-lg text-ink-faint hover:bg-danger/10 hover:text-danger">
                    <Trash2 className="size-4" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Account picker */}
      {entries.length > 0 && accounts.length > 0 && (
        <div className="mb-4 max-w-xs">
          <AccountSelect
            accounts={accounts}
            value={accountId}
            onChange={setAccountId}
            label={`Deposit ${activeFundName.toLowerCase()} into`}
          />
        </div>
      )}

      {/* Summary + submit */}
      {entries.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-primary/20 bg-primary/5 px-4 py-4 sm:px-5">
          <div>
            <div className="text-sm text-ink-muted">{validEntries.length} of {entries.length} valid</div>
            <div className="font-display text-2xl font-bold">{formatCurrency(totalAmount, { decimals: true })}</div>

          </div>
          <Button onClick={handleSubmit} disabled={pending || !validEntries.length} size="lg">
            {pending ? (
              <>
                <div className="size-4 animate-spin rounded-full border-2 border-white border-t-transparent" />
                Sending…
              </>
            ) : (
              <>
                <Send className="size-4" />
                {fundType === "tithes" ? "Record & send receipts" : `Record ${activeFundName}`}
              </>
            )}
          </Button>
        </div>
      )}

      {entries.length === 0 && (
        <div className="rounded-xl border-2 border-dashed border-line p-8 text-center">
          <Users className="mx-auto mb-3 size-10 text-ink-faint" />
          <p className="text-sm font-medium text-ink-muted">No entries yet</p>
          <p className="mt-1 text-xs text-ink-faint">Search for members or visitors above, or choose Not on the list</p>
        </div>
      )}
    </Card>
  );
}

/* ────── Lump-sum recorder (offering collected together) ────── */

function LumpSumRecorder({
  fundName, accounts, onSwitchToMembers,
}: {
  fundName: string;
  accounts: AccountOption[];
  onSwitchToMembers: () => void;
}) {
  return (
    <Card className="p-6">
      <div className="mb-5 flex items-center justify-between gap-3">
        <div>
          <h3 className="font-display text-lg font-semibold">Record {fundName}</h3>
          <p className="text-sm text-ink-muted">Collected together, so just enter the totals by how it was received. No names needed.</p>
        </div>
        <button type="button" onClick={onSwitchToMembers}
          className="shrink-0 rounded-lg border border-line px-2.5 py-1.5 text-xs font-medium text-ink-muted hover:bg-surface-2">
          Record per member instead
        </button>
      </div>
      <CollectionForm fundName={fundName} accounts={accounts} />
    </Card>
  );
}

/* ────── Weekly Records ────── */

function WeeklyRecords({ weeks }: { weeks: WeekGroup[] }) {
  const [expanded, setExpanded] = useState<Set<string>>(new Set(weeks.filter((w) => w.records.length > 0).map((w) => w.label)));

  const toggle = (label: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(label)) next.delete(label); else next.add(label);
      return next;
    });
  };

  const pg_weeks = usePagedList(weeks, 25, weeks.length);
  return (
    <div className="space-y-3">
      {pg_weeks.slice.map((week) => (
        <Card key={week.label} className="overflow-hidden">
          <button
            onClick={() => toggle(week.label)}
            className="flex w-full items-center justify-between px-5 py-4 text-left transition-colors hover:bg-surface-2/50"
          >
            <div className="flex items-center gap-3">
              {expanded.has(week.label) ? <ChevronDown className="size-4 text-ink-faint" /> : <ChevronRight className="size-4 text-ink-faint" />}
              <div>
                <span className="font-display text-sm font-semibold">{week.label}</span>
                <span className="ml-2 text-xs text-ink-faint">
                  {formatDate(week.startDate)} - {formatDate(week.endDate)}
                </span>
              </div>
            </div>
            <div className="flex items-center gap-3">
              <Badge variant="outline">{week.records.length} {week.records.length === 1 ? "payer" : "payers"}</Badge>
              <span className="font-display text-lg font-bold text-success">{formatCurrency(week.total)}</span>
            </div>
          </button>

          {expanded.has(week.label) && week.records.length > 0 && (
            <div className="border-t border-line divide-y divide-line-soft">
              {week.records.map((r) => {
                const Icon = methodIcon[r.method] ?? Banknote;
                return (
                  <div key={r.id} className="flex items-center gap-3 px-5 py-3">
                    <Avatar name={r.donorName} src={r.photoUrl ?? undefined} size="sm" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 text-sm font-medium"><span className="truncate">{r.donorName}</span>{r.isVisitor && <Badge variant="warning">Visitor</Badge>}{!r.personId && r.donorName !== "Anonymous" && <Badge>Guest</Badge>}</div>
                      <div className="flex items-center gap-1.5 text-xs text-ink-faint">
                        <Icon className="size-3" /> {r.method} · {formatDate(r.date)}
                      </div>
                    </div>
                    <div className="text-right">
                      <div className="text-sm font-semibold text-success">{formatCurrency(r.amount)}</div>
                      {r.receiptSent && (
                        <div className="flex items-center gap-1 text-xs text-success">
                          <CheckCircle2 className="size-3" /> Sent
                        </div>
                      )}
                      {r.phone && !r.receiptSent && (
                        <div className="flex items-center gap-1 text-xs text-warning">
                          <AlertCircle className="size-3" /> No receipt
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {expanded.has(week.label) && week.records.length === 0 && (
            <div className="border-t border-line px-5 py-6 text-center text-sm text-ink-faint">
              No tithes recorded this week
            </div>
          )}
        </Card>
      ))}
      {pg_weeks.pager}
    </div>
  );
}

/* ────── Monthly Report ────── */

function MonthlyReport({
  weeks,
  monthLabel,
  monthTotal,
  year,
  month,
}: {
  weeks: WeekGroup[];
  monthLabel: string;
  monthTotal: number;
  year: number;
  month: number;
}) {
  const allRecords = weeks.flatMap((w) => w.records);
  const uniquePayers = new Set(allRecords.map((r) => r.personId ?? r.donorName));
  const withReceipt = allRecords.filter((r) => r.receiptSent).length;

  const byPayer = new Map<string, { name: string; total: number; count: number }>();
  for (const r of allRecords) {
    const key = r.personId ?? r.donorName;
    const existing = byPayer.get(key);
    if (existing) {
      existing.total += r.amount;
      existing.count++;
    } else {
      byPayer.set(key, { name: r.donorName, total: r.amount, count: 1 });
    }
  }
  const payerList = [...byPayer.values()].sort((a, b) => b.total - a.total);

  return (
    <div className="space-y-4">
      {/* Summary card */}
      <Card className="p-6">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="font-display text-lg font-semibold">Tithe report - {monthLabel}</h3>
            <p className="text-sm text-ink-muted">{uniquePayers.size} unique payers · {allRecords.length} transactions · {withReceipt} receipts sent</p>
          </div>
          <a href={`/api/export/tithes?year=${year}&month=${month}`}>
            <Button variant="secondary" size="sm"><Download className="size-4" /> Export Excel</Button>
          </a>
        </div>

        <div className="mt-5 grid gap-4 sm:grid-cols-3">
          <div className="rounded-xl border border-line bg-surface-2/50 p-4 text-center">
            <div className="text-sm text-ink-muted">Total collected</div>
            <div className="mt-1 font-display text-2xl font-bold text-success">{formatCurrency(monthTotal, { decimals: true })}</div>
          </div>
          <div className="rounded-xl border border-line bg-surface-2/50 p-4 text-center">
            <div className="text-sm text-ink-muted">Unique payers</div>
            <div className="mt-1 font-display text-2xl font-bold">{uniquePayers.size}</div>
          </div>
          <div className="rounded-xl border border-line bg-surface-2/50 p-4 text-center">
            <div className="text-sm text-ink-muted">Avg per payer</div>
            <div className="mt-1 font-display text-2xl font-bold">
              {formatCurrency(uniquePayers.size ? Math.round(monthTotal / uniquePayers.size) : 0)}
            </div>
          </div>
        </div>
      </Card>

      {/* Weekly breakdown */}
      <Card className="overflow-hidden">
        <div className="border-b border-line p-5">
          <h3 className="font-display text-lg font-semibold">Weekly breakdown</h3>
        </div>
        <div className="divide-y divide-line-soft">
          {weeks.map((w) => (
            <div key={w.label} className="flex items-center justify-between px-5 py-3">
              <div>
                <span className="text-sm font-medium">{w.label}</span>
                <span className="ml-2 text-xs text-ink-faint">{formatDate(w.startDate)} - {formatDate(w.endDate)}</span>
              </div>
              <div className="flex items-center gap-4">
                <span className="text-xs text-ink-faint">{w.records.length} payers</span>
                <span className="font-display font-semibold text-success">{formatCurrency(w.total)}</span>
              </div>
            </div>
          ))}
        </div>
      </Card>

      {/* Top payers */}
      {payerList.length > 0 && (
        <Card className="overflow-hidden">
          <div className="border-b border-line p-5">
            <h3 className="font-display text-lg font-semibold">Payer summary</h3>
            <p className="text-sm text-ink-muted">All tithe payers for {monthLabel}, ranked by total</p>
          </div>
          <div className="divide-y divide-line-soft">
            {payerList.map((p, i) => (
              <div key={i} className="flex items-center gap-3 px-5 py-3">
                <span className="grid size-7 place-items-center rounded-full bg-surface-2 text-xs font-semibold text-ink-faint">{i + 1}</span>
                <Avatar name={p.name} size="sm" />
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-medium">{p.name}</div>
                  <div className="text-xs text-ink-faint">{p.count} {p.count === 1 ? "payment" : "payments"}</div>
                </div>
                <div className="font-display font-semibold text-success">{formatCurrency(p.total, { decimals: true })}</div>
              </div>
            ))}
          </div>
        </Card>
      )}
    </div>
  );
}
