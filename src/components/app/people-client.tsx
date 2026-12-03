"use client";

import { PhoneInput } from "@/components/ui/phone-input";
import { useMemo, useState, useEffect, useRef, useActionState } from "react";
import { ScanFace,
  Search, Plus, Phone, Mail, MapPin, X, Users, Pencil, Trash2,
  Briefcase, Heart, Shield, User, Grid3X3, List, ChevronRight, Download, MessageSquare, QrCode as QrIcon, Fingerprint,
  ArrowDownAZ, Filter, Crown, Baby, GraduationCap, School, UserPlus, Lock,
} from "lucide-react";
import Link from "@/components/ui/app-link";
import dynamic from "next/dynamic";
const QRCodeCanvas = dynamic(() => import("qrcode.react").then((m) => m.QRCodeCanvas), { ssr: false });
import { ImportModal } from "@/components/app/import-modal";
import { PageHeader } from "@/components/app/page-header";
import { Button } from "@/components/ui/button";
import { SubmitButton } from "@/components/ui/submit-button";
import { OnFormComplete } from "@/components/ui/form-effects";
import { Badge } from "@/components/ui/badge";
import { ClickableAvatar } from "@/components/ui/photo-lightbox";
import { Label, Textarea } from "@/components/ui/input";
import { updatePerson, deletePerson, createPersonState, loadPerson, searchPeople, deletePeople, peopleIdsMatching, afterDeletePeople } from "@/app/actions/people";
import { useRangeSelect } from "@/hooks/use-range-select";
import { useFeedback } from "@/components/ui/feedback";
import { notifyRecycleBinChanged } from "@/lib/recycle-bin-events";
import { ParentSelect } from "@/components/app/parent-select";
import { ListPager } from "@/components/ui/list-pager";
import { Spinner } from "@/components/ui/spinner";
import { updateChild, assignParent, createChildState } from "@/app/actions/children";
import { sendSmsToPerson } from "@/app/actions/communications";
import { BiometricRegisterButton, DeviceCheckinCard } from "@/components/app/biometric-register";
import { MemberFormFields, type MemberDefaults } from "@/components/app/member-form-fields";
import { MemberGroupFields } from "@/components/app/member-group-fields";
import { FamilySection } from "@/components/app/family-section";
import { MemberCategoryFields, type FormCategory } from "@/components/app/member-category-fields";
import type { PersonRow, PersonListRow } from "@/lib/data/people";
import type { FormField } from "@/lib/forms/registration";
import { formatDate, cn } from "@/lib/utils";
import { confirmBinDelete } from "@/lib/recycle-bin-events";
import { BIN_TOAST } from "@/lib/recycle-bin-config";

import { matchesPerson } from "@/lib/search";
import { ageOf } from "@/lib/age";
import { pressable } from "@/lib/a11y";
import { LOCKED_BADGE, LOCKED_LINE } from "@/lib/member-lock-core";
const ageGroupTabs = [
  { key: "adult", label: "Adults", icon: Users },
  { key: "teen", label: "Teens", icon: GraduationCap },
  { key: "child", label: "Children", icon: Baby },
] as const;
type AgeTab = (typeof ageGroupTabs)[number]["key"];

const segments = [
  { key: "all", label: "All" },
  { key: "active", label: "Active" },
  { key: "visitor", label: "Visitors" },
  { key: "inactive", label: "Inactive" },
] as const;

const engagementStyle: Record<PersonRow["engagement"], { label: string; variant: "success" | "primary" | "warning" | "info" }> = {
  active: { label: "Active", variant: "success" },
  "at-risk": { label: "Inactive", variant: "warning" },
  new: { label: "Visitor", variant: "info" },
};

function LockedBadge({ className }: { className?: string }) {
  return (
    <Badge variant="warning" className={cn("gap-1", className)} title={LOCKED_LINE}>
      <Lock className="size-3" /> {LOCKED_BADGE}
    </Badge>
  );
}

type AllStats = { totalAll: number; adults: number; teens: number; children: number; active: number; visitors: number; departments: number; visitorRecords: number; locked?: number };
type Dept = { id: string; name: string };
type Adult = { id: string; firstName: string; lastName: string };

export function PeopleClient({
  people, total: initialTotal, stats, canWrite, canDelete = false, departments, groups = [], formFields, adults, categories = [], leaderTitles = [], initialQuery = "", youth = null, idCardsLocked = false, ministryId,
}: {
  people: PersonListRow[]; total: number; stats: AllStats; canWrite: boolean; canDelete?: boolean; departments: Dept[]; groups?: { id: string; name: string }[]; formFields: FormField[]; adults?: Adult[]; categories?: FormCategory[]; leaderTitles?: string[]; initialQuery?: string; youth?: { label: string; min: number; max: number } | null; idCardsLocked?: boolean; ministryId?: string;
}) {
  const [ageTab, setAgeTab] = useState<AgeTab>("adult");
  const [query, setQuery] = useState(initialQuery);
  const [segment, setSegment] = useState<(typeof segments)[number]["key"]>("all");
  const [selected, setSelected] = useState<PersonRow | null>(null);
  const [editing, setEditing] = useState<PersonRow | null>(null);
  const [creating, setCreating] = useState(false);
  const [view, setView] = useState<"list" | "grid">("list");
  const [deptFilter, setDeptFilter] = useState("");
  const [groupFilter, setGroupFilter] = useState("");
  const [engFilter, setEngFilter] = useState("");
  const [catFilter, setCatFilter] = useState(""); // a category option id
  const [youthOnly, setYouthOnly] = useState(false);
  const [lockedOnly, setLockedOnly] = useState(false);
  const filterableCategories = categories.filter((c) => c.options.length > 0);
  const [sortBy, setSortBy] = useState<"name-az" | "name-za" | "newest" | "oldest">("name-az");

  const isAdultTab = ageTab === "adult";

  // The database does the searching, filtering, sorting and paging. Typing waits 300ms after the last key, then asks the
  // server for just the matching page. Filters and page changes ask straight away.
  const [rows, setRows] = useState<PersonListRow[]>(people);
  const [total, setTotal] = useState(initialTotal);
  const [pageNo, setPageNo] = useState(1);
  const [searching, setSearching] = useState(false);
  const [debounced, setDebounced] = useState(initialQuery);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(query.trim()), 300);
    return () => clearTimeout(t);
  }, [query]);

  const filterKey = `${ageTab}|${debounced}|${segment}|${deptFilter}|${groupFilter}|${engFilter}|${catFilter}|${sortBy}|${youthOnly}|${lockedOnly}`;

  // Ticking people to delete several at once. Ticks are kept across pages; a new search or filter clears them.
  const rowIds = useMemo(() => rows.map((r) => r.id), [rows]);
  const pick = useRangeSelect(rowIds);
  const { toast } = useFeedback();
  const [bulk, setBulk] = useState<{ done: number; of: number } | null>(null);
  const [selectingAll, setSelectingAll] = useState(false);
  const currentQuery = () => ({
    tab: ageTab, q: debounced, status: segment, department: deptFilter, groupId: groupFilter, engagement: engFilter,
    categoryOptionId: catFilter, youth: isAdultTab && youth && youthOnly ? { min: youth.min, max: youth.max } : null, sort: sortBy,
    locked: lockedOnly, ministryId,
  });
  async function selectAllMatching() {
    setSelectingAll(true);
    try {
      const r = await peopleIdsMatching(currentQuery());
      pick.setSel(new Set(r.ids));
      if (r.total > r.ids.length) toast(`Selected the first ${r.ids.length.toLocaleString()} of ${r.total.toLocaleString()}. Delete them, then select again for the rest.`, "info");
    } catch {
      toast("Couldn't select everyone. Check your connection and try again.", "error");
    } finally {
      setSelectingAll(false);
    }
  }
  async function deleteSelected() {
    const ids = [...pick.sel];
    if (!ids.length) return;
    const n = ids.length;
    if (!window.confirm(`Delete ${n.toLocaleString()} ${n === 1 ? "person" : "people"}?\n\nThey go to the Recycle Bin, so you can restore them from there if this was a mistake.`)) return;
    setBulk({ done: 0, of: n });
    let done = 0;
    let error = "";
    for (let i = 0; i < ids.length; i += 20) {
      const r = await deletePeople(ids.slice(i, i + 20)).catch(() => ({ ok: false as const, error: "The connection dropped." }));
      if (!r.ok) { error = r.error; break; }
      done += r.deleted;
      setBulk({ done: Math.min(i + 20, n), of: n });
    }
    await afterDeletePeople().catch(() => {});
    notifyRecycleBinChanged();
    setBulk(null);
    pick.clear();
    if (error) toast(`${done.toLocaleString()} deleted, then it stopped: ${error}`, "error");
    else toast(`${done.toLocaleString()} ${done === 1 ? "person" : "people"} moved to the Recycle Bin.`, "success");
  }
  const lastKey = useRef(filterKey);
  const reqId = useRef(0);
  const mounted = useRef(false);
  const pageSize = 25;
  const pages = Math.max(1, Math.ceil(total / pageSize));

  function runSearch(page: number) {
    const id = ++reqId.current;
    setSearching(true);
    searchPeople({
      tab: ageTab,
      q: debounced,
      status: segment,
      department: deptFilter,
      groupId: groupFilter,
      engagement: engFilter,
      categoryOptionId: catFilter,
      youth: isAdultTab && youth && youthOnly ? { min: youth.min, max: youth.max } : null,
      sort: sortBy,
      locked: lockedOnly,
      ministryId,
      page,
    })
      .then((res) => {
        if (id !== reqId.current) return; // a newer search has gone out; ignore this late answer
        setRows(res.rows);
        setTotal(res.total);
        setPageNo(res.page);
      })
      .catch(() => {})
      .finally(() => { if (id === reqId.current) setSearching(false); });
  }

  // A new search or filter: back to page 1. The first render already has page 1 from the server.
  useEffect(() => {
    if (!mounted.current) { mounted.current = true; return; }
    lastKey.current = filterKey;
    pick.clear();
    runSearch(1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterKey]);

  // After someone is added, edited or removed the page re-renders with fresh data: show the current page again.
  const seenPeople = useRef(people);
  useEffect(() => {
    if (seenPeople.current === people) return;
    seenPeople.current = people;
    runSearch(pageNo);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [people]);

  const hasAnyInTab = ageTab === "adult" ? stats.adults > 0 : ageTab === "teen" ? stats.teens > 0 : stats.children > 0;

  // The list only carries what a row needs. The full profile is fetched when someone opens it.
  const [opening, setOpening] = useState(false);
  async function openPerson(p: PersonListRow) {
    if (opening) return;
    setOpening(true);
    try {
      const full = await loadPerson(p.id);
      if (full) setSelected(full);
    } catch {
      // Could not load the profile (offline, or signed out): leave the list as it is.
    } finally {
      setOpening(false);
    }
  }

  const addLabel = ageTab === "child" ? "Add child" : ageTab === "teen" ? "Add teen" : "Add member";

  return (
    <div>
      <PageHeader title="People" description="Your whole congregation - members, families, teens and children.">
        {canWrite && isAdultTab && <ImportModal formFields={formFields} />}
        <a href={`/api/export/people?format=csv&ageGroup=${ageTab}`}>
          <Button size="sm" variant="secondary"><Download className="size-4" /> CSV</Button>
        </a>
        <a href={`/api/export/people?format=xlsx&ageGroup=${ageTab}`}>
          <Button size="sm" variant="secondary"><Download className="size-4" /> Excel</Button>
        </a>
        {/* Member ID cards are Starter and up; below that the button still shows, and leads to Billing. */}
        <Link href={idCardsLocked ? "/app/settings?tab=billing" : "/app/people/id-cards"}>
          <Button size="sm" variant="secondary"><QrIcon className="size-4" /> ID cards{idCardsLocked ? " (Starter)" : ""}</Button>
        </Link>
        <Button size="sm" onClick={() => setCreating(true)} disabled={!canWrite}>
          <Plus className="size-4" /> {addLabel}
        </Button>
      </PageHeader>

      {/* ── Stat cards with total ── */}
      <div className="mb-5 grid grid-cols-2 gap-3 sm:grid-cols-5">
        {[
          { label: "Total", value: stats.totalAll, icon: Users, color: "bg-primary/10 text-primary-bright" },
          { label: "Adults", value: stats.adults, icon: User, color: "bg-success/10 text-success" },
          { label: "Teens", value: stats.teens, icon: GraduationCap, color: "bg-gold/10 text-gold" },
          { label: "Children", value: stats.children, icon: Baby, color: "bg-info/10 text-info" },
          { label: "Departments", value: stats.departments, icon: Grid3X3, color: "bg-primary/10 text-primary-bright" },
        ].map((s) => (
          <div key={s.label} className="group rounded-2xl border border-line bg-surface p-4 shadow-sm transition-all duration-200 hover:-translate-y-0.5 hover:border-primary/20 hover:shadow-md">
            <div className="flex items-center justify-between">
              <div className="text-xs font-medium text-ink-muted">{s.label}</div>
              <span className={cn("grid size-8 place-items-center rounded-lg", s.color)}>
                <s.icon className="size-3.5" />
              </span>
            </div>
            <div className="mt-2 font-display text-2xl font-bold">{s.value}</div>
          </div>
        ))}
      </div>

      {/* ── ADULTS | TEENS | CHILDREN | VISITORS tabs ──
           Visitors are not an age group and never live in this list: the tab carries you over to
           Visitors, where the reason they came and their follow-up are kept. */}
      <div className="mb-4 flex items-center gap-1 rounded-xl border border-line bg-surface-2/50 p-1">
        {ageGroupTabs.map((tab) => {
          const count = tab.key === "adult" ? stats.adults : tab.key === "teen" ? stats.teens : stats.children;
          return (
            <button
              key={tab.key}
              onClick={() => { setAgeTab(tab.key); setSegment("all"); setQuery(""); }}
              className={cn(
                "flex flex-1 items-center justify-center gap-2 rounded-lg px-4 py-2.5 text-sm font-semibold transition-all duration-200",
                ageTab === tab.key
                  ? "bg-surface text-ink shadow-sm"
                  : "text-ink-muted hover:text-ink",
              )}
            >
              <tab.icon className="size-4" />
              {tab.label}
              <span className={cn(
                "rounded-full px-2 py-0.5 text-xs font-medium",
                ageTab === tab.key ? "bg-primary/10 text-primary-bright" : "bg-surface-2 text-ink-faint",
              )}>
                {count}
              </span>
            </button>
          );
        })}
        <Link
          href="/app/visitors"
          className="flex flex-1 items-center justify-center gap-2 rounded-lg px-4 py-2.5 text-sm font-semibold text-ink-muted transition-all duration-200 hover:text-ink"
        >
          <UserPlus className="size-4" />
          Visitors
          <span className="rounded-full bg-surface-2 px-2 py-0.5 text-xs font-medium text-ink-faint">
            {stats.visitorRecords}
          </span>
        </Link>
      </div>

      {/* ── Filters bar ── */}
      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap gap-1.5">
          {isAdultTab && segments.map((s) => (
            <button
              key={s.key}
              onClick={() => setSegment(s.key)}
              className={cn(
                "rounded-lg px-3 py-1.5 text-sm font-medium transition-all duration-200",
                segment === s.key ? "bg-primary/10 text-primary-bright shadow-sm" : "text-ink-muted hover:bg-surface-2",
              )}
            >
              {s.label}
            </button>
          ))}
          {isAdultTab && youth && (
            <button
              onClick={() => setYouthOnly((v) => !v)}
              aria-pressed={youthOnly}
              className={cn("rounded-lg px-3 py-1.5 text-sm font-medium transition-all duration-200", youthOnly ? "bg-gold/15 text-gold shadow-sm" : "text-ink-muted hover:bg-surface-2")}
            >
              {youth.label} ({youth.min} to {youth.max})
            </button>
          )}
          {(stats.locked ?? 0) > 0 && (
            <button
              onClick={() => setLockedOnly((v) => !v)}
              aria-pressed={lockedOnly}
              title={LOCKED_LINE}
              className={cn("inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium transition-all duration-200", lockedOnly ? "bg-amber-500/15 text-amber-700 shadow-sm dark:text-amber-300" : "text-ink-muted hover:bg-surface-2")}
            >
              <Lock className="size-3.5" /> {LOCKED_BADGE} ({(stats.locked ?? 0).toLocaleString()})
            </button>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {isAdultTab && (
            <>
              <select
                value={deptFilter}
                onChange={(e) => setDeptFilter(e.target.value)}
                className="h-9 rounded-lg border border-line bg-surface px-2.5 text-xs text-ink focus-visible:border-primary/50 focus-visible:outline-none"
              >
                <option value="">All departments</option>
                {departments.map((d) => <option key={d.id} value={d.name}>{d.name}</option>)}
              </select>
              <select
                value={engFilter}
                onChange={(e) => setEngFilter(e.target.value)}
                className="h-9 rounded-lg border border-line bg-surface px-2.5 text-xs text-ink focus-visible:border-primary/50 focus-visible:outline-none"
              >
                <option value="">All status</option>
                <option value="active">Active</option>
                <option value="at-risk">Inactive</option>
                <option value="new">Visitor</option>
              </select>
            </>
          )}
          {filterableCategories.length > 0 && (
            <select
              value={catFilter}
              onChange={(e) => setCatFilter(e.target.value)}
              aria-label="Filter by zone, fellowship and other categories"
              className="h-9 rounded-lg border border-line bg-surface px-2.5 text-xs text-ink focus-visible:border-primary/50 focus-visible:outline-none"
            >
              <option value="">All {filterableCategories.map((c) => c.name.toLowerCase()).join(" / ")}</option>
              {filterableCategories.map((c) => (
                <optgroup key={c.id} label={c.name}>
                  {c.options.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                </optgroup>
              ))}
            </select>
          )}
          {groups.length > 0 && (
            <select
              value={groupFilter}
              onChange={(e) => setGroupFilter(e.target.value)}
              className="h-9 rounded-lg border border-line bg-surface px-2.5 text-xs text-ink focus-visible:border-primary/50 focus-visible:outline-none"
              aria-label="Group"
            >
              <option value="">All groups</option>
              {groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
            </select>
          )}
          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as typeof sortBy)}
            className="h-9 rounded-lg border border-line bg-surface px-2.5 text-xs text-ink focus-visible:border-primary/50 focus-visible:outline-none"
          >
            <option value="name-az">A → Z</option>
            <option value="name-za">Z → A</option>
            <option value="newest">Newest first</option>
            <option value="oldest">Oldest first</option>
          </select>
          {(deptFilter || engFilter || catFilter || groupFilter) && (
            <button onClick={() => { setDeptFilter(""); setEngFilter(""); setCatFilter(""); setGroupFilter(""); }} className="text-xs text-primary-bright hover:underline">
              Clear filters
            </button>
          )}
          <div className="flex rounded-lg border border-line">
            <button
              onClick={() => setView("list")}
              className={cn("grid size-9 place-items-center rounded-l-lg transition-colors", view === "list" ? "bg-primary/10 text-primary-bright" : "text-ink-faint hover:bg-surface-2")}
            >
              <List className="size-4" />
            </button>
            <button
              onClick={() => setView("grid")}
              className={cn("grid size-9 place-items-center rounded-r-lg border-l border-line transition-colors", view === "grid" ? "bg-primary/10 text-primary-bright" : "text-ink-faint hover:bg-surface-2")}
            >
              <Grid3X3 className="size-4" />
            </button>
          </div>
          <div className="relative">
            <Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-faint" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={`Search ${ageTab === "adult" ? "people" : ageTab === "teen" ? "teens" : "children"} by name, phone or ID...`}
              className="h-10 w-full rounded-xl border border-line bg-surface pl-9 pr-9 text-sm placeholder:text-ink-faint focus-visible:border-primary/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20 sm:w-64"
            />
            {searching && <Spinner className="absolute right-3 top-1/2 size-4 -translate-y-1/2 text-ink-faint" />}
          </div>
        </div>
      </div>

      {rows.length === 0 ? (
        <EmptyState query={query} hasAny={hasAnyInTab} canWrite={canWrite} onAdd={() => setCreating(true)} ageTab={ageTab} />
      ) : view === "grid" ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {rows.map((p, i) => {
            const eng = engagementStyle[p.engagement];
            return (
              <div
                key={p.id}
                onClick={() => openPerson(p)}
                role="button"
                {...pressable(() => openPerson(p))}
                className={cn("group relative cursor-pointer rounded-2xl border bg-surface p-5 shadow-sm transition-all duration-200 hover:-translate-y-1 hover:border-primary/20 hover:shadow-md", pick.sel.has(p.id) ? "border-primary/50 ring-2 ring-primary/20" : "border-line")}
                style={{ animationDelay: `${i * 30}ms` }}
              >
                {canDelete && (
                  <span className="absolute left-2 top-2 grid size-9 place-items-center" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
                    <input type="checkbox" aria-label={`Select ${p.fullName}`} checked={pick.sel.has(p.id)} readOnly onClick={(e) => pick.tick(p.id, e.shiftKey)} className="size-4 cursor-pointer accent-[var(--color-primary)]" />
                  </span>
                )}
                <div className="flex flex-col items-center text-center">
                  <ClickableAvatar name={p.fullName} photoUrl={p.photoUrl} gender={p.gender} size="lg" />
                  <h3 className="mt-3 font-display text-sm font-semibold">{p.fullName}</h3>
                  {isAdultTab && p.leaderTitle && <p className="mt-0.5 text-xs font-medium text-gold">{p.leaderTitle}</p>}
                  {isAdultTab && !p.leaderTitle && p.positions.length > 0 && (
                    <p className="mt-0.5 text-xs font-medium text-primary-bright">{p.positions[0].position} - {p.positions[0].departmentName}</p>
                  )}
                  <p className="mt-0.5 text-xs text-ink-faint">{p.memberId ?? p.email ?? p.phone ?? "---"}</p>
                  <div className="mt-3 flex flex-wrap justify-center gap-1.5">
                    {isAdultTab && <Badge variant={eng.variant} className="text-[10px]">{eng.label}</Badge>}
                    {!isAdultTab && (
                      <Badge variant={p.ageGroup === "teen" ? "gold" : "info"} className="text-[10px] capitalize">
                        {p.ageGroup}
                      </Badge>
                    )}
                    {p.departments[0] && <Badge variant="default" className="text-[10px]">{p.departments[0]}</Badge>}
                    {p.locked && <LockedBadge className="text-[10px]" />}
                  </div>
                  {!isAdultTab && p.parentName && (
                    <p className="mt-2 text-xs text-ink-faint">Parent: {p.parentName}</p>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="overflow-x-auto rounded-2xl border border-line bg-surface shadow-sm">
          <table className={cn("w-full min-w-[44rem] text-sm", canDelete && "select-none")}>
            <thead className="border-b border-line bg-surface-2/50 text-left text-xs uppercase tracking-wide text-ink-faint">
              <tr>
                {canDelete && (
                  <th className="w-10 py-4 pl-4 pr-0">
                    <input type="checkbox" aria-label="Select everyone on this page" checked={pick.allOn} onChange={pick.toggleAll} className="size-4 cursor-pointer accent-[var(--color-primary)]" />
                  </th>
                )}
                <th className="p-4 font-medium">Name</th>
                {isAdultTab ? (
                  <>
                    <th className="hidden p-4 font-medium md:table-cell">Department</th>
                    <th className="p-4 font-medium">Status</th>
                    <th className="hidden p-4 font-medium sm:table-cell">Joined</th>
                  </>
                ) : (
                  <>
                    <th className="hidden p-4 font-medium md:table-cell">Parent / Guardian</th>
                    <th className="hidden p-4 font-medium lg:table-cell">School</th>
                  </>
                )}
                <th className="p-4 font-medium w-10"></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((p) => {
                const eng = engagementStyle[p.engagement];
                return (
                  <tr
                    key={p.id}
                    onClick={() => openPerson(p)}
                    {...pressable(() => openPerson(p))}
                    className={cn("group cursor-pointer border-b border-line-soft transition-colors last:border-0 hover:bg-surface-2/50", pick.sel.has(p.id) && "bg-primary/[0.06]")}
                  >
                    {canDelete && (
                      <td className="py-4 pl-4 pr-0" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
                        <input type="checkbox" aria-label={`Select ${p.fullName}`} checked={pick.sel.has(p.id)} readOnly onClick={(e) => pick.tick(p.id, e.shiftKey)} className="size-4 cursor-pointer accent-[var(--color-primary)]" />
                      </td>
                    )}
                    <td className="p-4">
                      <div className="flex items-center gap-3">
                        <ClickableAvatar name={p.fullName} photoUrl={p.photoUrl} gender={p.gender} size="sm" />
                        <div>
                          <div className="flex flex-wrap items-center gap-1.5 font-medium text-ink">{p.fullName}{p.locked && <LockedBadge className="text-[10px]" />}</div>
                          <div className="text-xs text-ink-faint">{p.memberId ?? p.email ?? p.phone ?? "---"}</div>
                        </div>
                      </div>
                    </td>
                    {isAdultTab ? (
                      <>
                        <td className="hidden p-4 md:table-cell">
                          {p.departments.length ? (
                            <div className="flex flex-wrap gap-1">
                              {p.departments.slice(0, 2).map((d) => <Badge key={d} variant="default" className="text-[10px]">{d}</Badge>)}
                              {p.departments.length > 2 && <span className="text-xs text-ink-faint">+{p.departments.length - 2}</span>}
                            </div>
                          ) : (
                            <span className="text-xs text-ink-faint">---</span>
                          )}
                        </td>
                        <td className="p-4"><Badge variant={eng.variant}>{eng.label}</Badge></td>
                        <td className="hidden p-4 text-ink-muted sm:table-cell">{formatDate(p.joined)}</td>
                      </>
                    ) : (
                      <>
                        <td className="hidden p-4 text-ink-muted md:table-cell">
                          {p.parentName ?? p.guardianName ?? "---"}
                        </td>
                        <td className="hidden p-4 text-ink-muted lg:table-cell">
                          {p.school ? `${p.school}${p.grade ? ` · ${p.grade}` : ""}` : "---"}
                        </td>
                      </>
                    )}
                    <td className="p-4">
                      <ChevronRight className="size-4 text-ink-faint opacity-0 transition-opacity group-hover:opacity-100" />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {total > pageSize && <ListPager page={pageNo} pages={pages} total={total} size={pageSize} onPage={(p) => runSearch(p)} />}
      {canDelete && rows.length > 0 && pick.sel.size === 0 && (
        <p className="mt-3 hidden text-xs text-ink-faint sm:block">Tip: tick one person, hold Shift and tick another to select everyone in between.</p>
      )}

      {canDelete && pick.sel.size > 0 && (
        <div className="fixed inset-x-3 bottom-3 z-[45] mx-auto flex max-w-2xl flex-wrap items-center gap-2 rounded-2xl border border-line bg-surface p-3 shadow-2xl sm:bottom-5">
          <span className="text-sm font-semibold text-ink">{pick.sel.size.toLocaleString()} selected</span>
          {pick.sel.size < total && (
            <button type="button" onClick={selectAllMatching} disabled={selectingAll || !!bulk} className="inline-flex items-center gap-1.5 text-sm font-medium text-primary-bright underline-offset-2 hover:underline disabled:opacity-50">
              {selectingAll ? <><Spinner className="size-3.5" /> Selecting…</> : `Select all ${total.toLocaleString()}`}
            </button>
          )}
          <div className="ml-auto flex items-center gap-2">
            <Button size="sm" variant="ghost" onClick={pick.clear} disabled={!!bulk}>Clear</Button>
            <Button size="sm" variant="danger" onClick={deleteSelected} disabled={!!bulk}>
              {bulk ? <><Spinner className="size-4" /> Deleting {bulk.done.toLocaleString()} of {bulk.of.toLocaleString()}…</> : <><Trash2 className="size-4" /> Delete selected</>}
            </Button>
          </div>
        </div>
      )}
      {opening && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/20" role="status" aria-live="polite">
          <div className="flex items-center gap-2 rounded-xl border border-line bg-surface px-4 py-3 text-sm text-ink shadow-lg"><Spinner className="size-4" /> Opening profile...</div>
        </div>
      )}
      {selected && (
        <PersonDrawer
          person={selected}
          canWrite={canWrite}
          adults={adults}
          categories={categories}
          onClose={() => setSelected(null)}
          onEdit={() => { setEditing(selected); setSelected(null); }}
        />
      )}
      {(creating || editing) && (
        <PersonForm
          person={editing}
          departments={departments}
          groups={groups}
          formFields={formFields}
          adults={adults}
          categories={categories}
          leaderTitles={leaderTitles}
          ageTab={ageTab}
          ministryId={ministryId}
          onClose={() => { setCreating(false); setEditing(null); }}
        />
      )}
    </div>
  );
}

function EmptyState({ query, hasAny, canWrite, onAdd, ageTab }: { query: string; hasAny: boolean; canWrite: boolean; onAdd: () => void; ageTab: AgeTab }) {
  const Icon = ageTab === "child" ? Baby : ageTab === "teen" ? GraduationCap : Users;
  const label = ageTab === "child" ? "children" : ageTab === "teen" ? "teens" : "members";
  return (
    <div className="grid place-items-center rounded-2xl border border-dashed border-line py-20 text-center">
      <div className="mb-4 grid size-14 place-items-center rounded-2xl border border-line bg-surface text-ink-muted">
        <Icon className="size-6" />
      </div>
      <h3 className="font-display text-lg font-semibold">{hasAny ? "No results" : `No ${label} yet`}</h3>
      <p className="mt-1 max-w-xs text-sm text-ink-muted">
        {query ? `No one matches "${query}".` : `Add ${label} to your directory.`}
      </p>
      {!hasAny && canWrite && (
        <Button className="mt-5" onClick={onAdd}><Plus className="size-4" /> Add {ageTab === "child" ? "child" : ageTab === "teen" ? "teen" : "member"}</Button>
      )}
    </div>
  );
}

function PersonDrawer({ person, canWrite, adults, categories = [], onClose, onEdit }: { person: PersonRow; canWrite: boolean; adults?: Adult[]; categories?: FormCategory[]; onClose: () => void; onEdit: () => void }) {
  const eng = engagementStyle[person.engagement];
  const [smsOpen, setSmsOpen] = useState(false);
  const [qrOpen, setQrOpen] = useState(false);
  const isYouth = person.ageGroup === "teen" || person.ageGroup === "child";
  // Locked by the plan's member limit: read-only, but can still be removed.
  const editable = canWrite && !person.locked;

  return (
    <>
      <div className="fixed inset-0 z-40 bg-black/40 backdrop-blur-sm" onClick={onClose} />
      <div className="fixed inset-y-0 right-0 z-50 w-full max-w-md overflow-y-auto overscroll-contain border-l border-line bg-surface shadow-2xl animate-fade-up">
        <div className="relative bg-gradient-to-br from-primary/8 via-surface to-surface px-6 pb-4 pt-6">
          <button onClick={onClose} className="absolute right-4 top-4 grid size-9 place-items-center rounded-lg text-ink-muted transition-colors hover:bg-surface-2">
            <X className="size-5" />
          </button>
          <div className="flex items-center gap-4">
            <ClickableAvatar name={person.fullName} photoUrl={person.photoUrl} gender={person.gender} size="lg" className="ring-4 ring-surface" />
            <div>
              <h2 className="font-display text-xl font-bold">
                {person.fullName}
              </h2>
              {person.memberId && (
                <button onClick={() => setQrOpen(true)} className="mt-0.5 inline-flex items-center gap-1 font-mono text-xs text-ink-faint hover:text-primary-bright">
                  {person.memberId} <QrIcon className="size-3" />
                </button>
              )}
              {person.leaderTitle && (
                <div className="mt-1 text-sm font-medium text-gold">{person.leaderTitle}</div>
              )}
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                {isYouth ? (
                  <Badge variant={person.ageGroup === "teen" ? "gold" : "info"} className="capitalize">{person.ageGroup}</Badge>
                ) : (
                  <Badge variant={eng.variant}>{eng.label}</Badge>
                )}
                {person.biometricRegistered && (
                  <Badge variant="success" className="gap-1" title="Fingerprint saved from the USB scanner"><Fingerprint className="size-3" /> Fingerprint</Badge>
                )}
                {person.deviceCheckin && (
                  <Badge variant="info" className="gap-1" title="Checks in on a face, palm or fingerprint device"><ScanFace className="size-3" /> Device check-in</Badge>
                )}
                {!person.biometricRegistered && !person.deviceCheckin && (
                  <Badge variant="default" className="gap-1 bg-amber-100 text-amber-700"><Fingerprint className="size-3" /> No biometrics</Badge>
                )}
                {person.locked && <LockedBadge />}
              </div>
            </div>
          </div>
          {person.locked && (
            <p className="mt-3 flex items-start gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-ink">
              <Lock className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
              <span>{LOCKED_LINE}</span>
            </p>
          )}
        </div>

        <div className="px-6 pb-6">
          <div className="mt-4 space-y-1">
            <DetailRow icon={Phone} value={person.phone ?? "No phone"} />
            <DetailRow icon={Mail} value={person.email ?? "No email"} />
            <DetailRow icon={MapPin} value={person.location ?? person.town ?? "No location"} />
            {person.occupation && <DetailRow icon={Briefcase} value={person.occupation} />}
            {person.gender && <DetailRow icon={User} value={person.gender} />}
            {person.maritalStatus && <DetailRow icon={Heart} value={person.maritalStatus} />}
            {person.nationality && <DetailRow icon={Shield} value={person.nationality} />}
            {person.dateOfBirth && <DetailRow icon={Baby} value={formatDate(person.dateOfBirth)} />}
          </div>

          {/* Parent / Guardian section for teens and children */}
          {isYouth && (
            <Section title="Parent / Guardian">
              {person.parentName ? (
                <div className="rounded-xl border border-line bg-surface-2/40 p-3">
                  <div className="flex items-center gap-2">
                    <Heart className="size-4 text-primary-bright" />
                    <span className="text-sm font-medium">{person.parentName}</span>
                    <Badge variant="primary" className="text-[10px]">Linked member</Badge>
                  </div>
                </div>
              ) : person.guardianName ? (
                <div className="rounded-xl border border-line bg-surface-2/40 p-3 text-sm">
                  <div className="font-medium">{person.guardianName}</div>
                  {person.guardianPhone && <div className="mt-1 text-ink-muted">{person.guardianPhone}</div>}
                </div>
              ) : (
                <p className="text-sm text-ink-faint">No parent assigned</p>
              )}

              {editable && (
                <form action={assignParent} className="mt-3 flex items-end gap-2">
                  <input type="hidden" name="childId" value={person.id} />
                  <div className="flex-1">
                    <Label htmlFor="parentId" className="text-xs">Assign parent (member)</Label>
                    <ParentSelect parentId={person.parentId} parentName={person.parentName} />
                  </div>
                  <SubmitButton size="sm" pendingLabel="Saving…" successMessage="Parent assigned">Save</SubmitButton>
                </form>
              )}
            </Section>
          )}

          {/* School info for teens/children */}
          {isYouth && (person.school || person.grade) && (
            <Section title="School">
              <div className="space-y-1">
                {person.school && <DetailRow icon={School} value={person.school} />}
                {person.grade && <DetailRow icon={GraduationCap} value={person.grade} />}
              </div>
            </Section>
          )}

          <Section title="Family and marriage"><FamilySection key={person.id} personId={person.id} lastName={person.lastName} canWrite={editable} /></Section>

          {person.departments.length > 0 && (
            <Section title="Departments">
              <div className="flex flex-wrap gap-1.5">
                {person.departments.map((d) => <Badge key={d} variant="primary">{d}</Badge>)}
              </div>
            </Section>
          )}

          {categories.map((c) => {
            const mine = c.options.filter((o) => person.categoryOptionIds.includes(o.id));
            if (!mine.length) return null;
            return (
              <Section key={c.id} title={c.name}>
                <div className="flex flex-wrap gap-1.5">
                  {mine.map((o) => <Badge key={o.id} variant="primary">{o.name}</Badge>)}
                </div>
              </Section>
            );
          })}

          {person.positions.length > 0 && (
            <Section title="Leadership positions">
              <div className="space-y-1.5">
                {person.positions.map((pos) => (
                  <div key={pos.id} className="flex items-center gap-2 rounded-lg bg-gold/5 px-3 py-2">
                    <Crown className="size-3.5 text-gold" />
                    <span className="text-sm font-medium text-ink">{pos.position}</span>
                    <span className="text-xs text-ink-faint">- {pos.departmentName}</span>
                  </div>
                ))}
              </div>
            </Section>
          )}

          <Section title="Ministry involvement">
            {person.ministries.length ? (
              <div className="flex flex-wrap gap-1.5">{person.ministries.map((m) => <Badge key={m} variant="primary">{m}</Badge>)}</div>
            ) : (
              <p className="text-sm text-ink-faint">Not yet in a ministry.</p>
            )}
          </Section>

          <Section title="Key dates">
            <div className="grid grid-cols-2 gap-3">
              <DateBox label="Birthday" value={person.dateOfBirth ? formatDate(person.dateOfBirth) : person.birthday ?? "---"} />
              <DateBox label="Joined" value={formatDate(person.joined)} />
            </div>
          </Section>

          {(person.emergencyName || person.emergencyPhone) && (
            <Section title="Emergency contact">
              <div className="rounded-xl border border-line bg-surface-2/40 p-3 text-sm">
                {person.emergencyName && <div className="font-medium">{person.emergencyName}</div>}
                {person.emergencyRelation && <div className="text-xs text-ink-faint">{person.emergencyRelation}</div>}
                {person.emergencyPhone && <div className="mt-1 text-ink-muted">{person.emergencyPhone}</div>}
              </div>
            </Section>
          )}

          <DeviceCheckinCard personId={person.id} />

          {editable && (
            <div className="mt-4">
              <BiometricRegisterButton
                personId={person.id}
                personName={person.fullName}
                isRegistered={person.biometricRegistered}
              />
            </div>
          )}

          {canWrite && (
            <div className="mt-4 flex gap-2">
              {editable && <Button className="flex-1" onClick={onEdit}><Pencil className="size-4" /> Edit profile</Button>}
              {editable && person.phone && (
                <Button variant="secondary" onClick={() => setSmsOpen(true)}><MessageSquare className="size-4" /> SMS</Button>
              )}
              <form
                action={deletePerson.bind(null, person.id)}
                onSubmit={(e) => {
                  if (!confirmBinDelete(`Remove ${person.fullName} from your members?`)) {
                    e.preventDefault();
                  }
                }}
              >
                <SubmitButton variant="danger" pendingLabel="Removing…" successMessage={BIN_TOAST}><Trash2 className="size-4" /></SubmitButton>
                <OnFormComplete onComplete={onClose} />
              </form>
            </div>
          )}
        </div>
      </div>
      {smsOpen && <SmsModal person={person} onClose={() => setSmsOpen(false)} />}
      {qrOpen && person.memberId && <MemberQrModal person={person} onClose={() => setQrOpen(false)} />}
    </>
  );
}

function MemberQrModal({ person, onClose }: { person: PersonRow; onClose: () => void }) {
  function download() {
    const canvas = document.getElementById("member-qr-canvas") as HTMLCanvasElement | null;
    if (!canvas) return;
    const a = document.createElement("a");
    a.href = canvas.toDataURL("image/png");
    a.download = `${person.memberId}-${person.fullName.replace(/\s+/g, "-")}.png`;
    a.click();
  }
  return (
    <>
      <div className="fixed inset-0 z-[60] bg-black/40 backdrop-blur-sm" onClick={onClose} />
      <div className="fixed left-1/2 top-1/2 z-[60] w-full max-w-xs -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-line bg-surface p-6 text-center shadow-2xl animate-fade-up">
        <button onClick={onClose} className="absolute right-3 top-3 grid size-8 place-items-center rounded-lg text-ink-muted hover:bg-surface-2"><X className="size-4" /></button>
        <h2 className="font-display text-lg font-bold">{person.fullName}</h2>
        <p className="font-mono text-xs text-ink-faint">{person.memberId}</p>
        <div className="mt-4 inline-block rounded-2xl bg-white p-3 ring-1 ring-line">
          <QRCodeCanvas id="member-qr-canvas" value={person.memberId ?? ""} size={200} level="M" fgColor="#0d7377" />
        </div>
        <p className="mt-3 text-xs text-ink-muted">Scan at check-in to mark {person.firstName} present.</p>
        <Button className="mt-4 w-full" variant="secondary" onClick={download}><Download className="size-4" /> Download QR</Button>
      </div>
    </>
  );
}

function SmsModal({ person, onClose }: { person: PersonRow; onClose: () => void }) {
  return (
    <>
      <div className="fixed inset-0 z-[60] bg-black/40 backdrop-blur-sm" onClick={onClose} />
      <div className="fixed left-1/2 top-1/2 z-[60] w-full max-w-md -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-line bg-surface p-6 shadow-2xl animate-fade-up">
        <div className="mb-4 flex items-center justify-between">
          <div>
            <h2 className="font-display text-lg font-bold">Send SMS</h2>
            <p className="text-xs text-ink-faint">To {person.fullName} · {person.phone}</p>
          </div>
          <button onClick={onClose} className="grid size-9 place-items-center rounded-lg text-ink-muted hover:bg-surface-2"><X className="size-5" /></button>
        </div>
        <form action={sendSmsToPerson} className="space-y-3">
          <input type="hidden" name="personId" value={person.id} />
          <Textarea name="message" required placeholder={`Hi ${person.firstName}, …`} className="min-h-28" />
          <div className="flex gap-2">
            <Button type="button" variant="secondary" className="flex-1" onClick={onClose}>Cancel</Button>
            <SubmitButton className="flex-1" pendingLabel="Sending…" successMessage="SMS sent">Send SMS</SubmitButton>
          </div>
          <OnFormComplete onComplete={onClose} />
          <p className="text-center text-xs text-ink-faint">Billed to your SMS credits · sender shows your church name.</p>
        </form>
      </div>
    </>
  );
}

function buildDefaults(fields: FormField[], person: PersonRow): MemberDefaults {
  const scalars: Record<string, string> = {};
  for (const f of fields) {
    if (f.id === "department" || f.type === "image") continue;
    if (f.system) {
      const v = (person as unknown as Record<string, unknown>)[f.id];
      if (f.id === "baptized") scalars[f.id] = v === true ? "Yes" : v === false ? "No" : "";
      else if (v != null) scalars[f.id] = String(v);
    } else {
      const cv = person.customFields[f.label];
      if (cv) scalars[f.id] = cv;
    }
  }
  return { scalars, departments: person.departments, photoUrl: person.photoUrl ?? "" };
}

type AddResult = { ok: boolean; personId?: string; name?: string; error?: string } | null;

function PersonForm({
  person, departments, groups = [], formFields, adults, categories = [], leaderTitles = [], ageTab, ministryId, onClose,
}: {
  person: PersonRow | null; departments: Dept[]; groups?: { id: string; name: string }[]; formFields: FormField[]; adults?: Adult[]; categories?: FormCategory[]; leaderTitles?: string[]; ageTab: AgeTab; ministryId?: string; onClose: () => void;
}) {
  const isEdit = !!person;
  const currentTitle = person?.leaderTitle ?? "";
  const [titleChoice, setTitleChoice] = useState(currentTitle);
  // The church's list, plus this person's own title if it is no longer on the list, so editing never wipes it.
  const titleOptions = currentTitle && !leaderTitles.some((t) => t.toLowerCase() === currentTitle.toLowerCase()) ? [...leaderTitles, currentTitle] : leaderTitles;
  const personAge = person ? (person.ageGroup ?? "adult") : ageTab;
  const isYouth = personAge === "teen" || personAge === "child";
  const defaults = person ? buildDefaults(formFields, person) : undefined;
  const selectBase =
    "flex h-11 w-full rounded-xl border border-line bg-surface px-3 text-sm focus-visible:border-primary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30";
  const inputBase =
    "flex h-11 w-full rounded-xl border border-line bg-surface px-3.5 text-sm focus-visible:border-primary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/25";

  // Add flow uses useActionState so we can grab the new personId and offer
  // fingerprint enrollment right after saving (admin-only - never on the public
  // join form). Edit flow keeps the plain action + auto-close.
  const [addResult, addAction] = useActionState<AddResult, FormData>(
    isYouth ? createChildState : createPersonState,
    null,
  );
  const [added, setAdded] = useState<{ personId: string; name: string } | null>(null);
  useEffect(() => {
    if (!isEdit && addResult?.ok && addResult.personId) {
      setAdded({ personId: addResult.personId, name: addResult.name ?? "New member" });
    }
  }, [addResult, isEdit]);

  const formAction = isEdit ? (isYouth ? updateChild : updatePerson) : addAction;

  const title = isYouth
    ? (isEdit ? `Edit ${personAge}` : `Add ${personAge === "child" ? "child" : "teen"}`)
    : (isEdit ? "Edit member" : "Add member");

  return (
    <>
      <div className="fixed inset-0 z-40 bg-black/40 backdrop-blur-sm" onClick={onClose} />
      <div className="fixed left-1/2 top-1/2 z-50 w-full max-w-2xl max-h-[90vh] -translate-x-1/2 -translate-y-1/2 overflow-y-auto overscroll-contain rounded-2xl border border-line bg-surface p-6 shadow-2xl animate-fade-up">
        <div className="mb-5 flex items-center justify-between">
          <div>
            <h2 className="font-display text-xl font-bold">{added ? "Member added" : title}</h2>
            {isEdit && person?.memberId && (
              <p className="mt-0.5 text-xs text-ink-faint">
                <span className="font-mono">{person.memberId}</span> · Joined {formatDate(person.joined)}
              </p>
            )}
          </div>
          <button onClick={onClose} className="grid size-9 place-items-center rounded-lg text-ink-muted hover:bg-surface-2"><X className="size-5" /></button>
        </div>
        {added ? (
          <div className="text-center">
            <div className="mx-auto flex size-16 items-center justify-center rounded-full bg-success/10">
              <Users className="size-8 text-success" />
            </div>
            <h3 className="mt-4 font-display text-lg font-bold">{added.name} is on your list</h3>
            <p className="mx-auto mt-2 max-w-sm text-sm text-ink-muted">
              Want to enrol a fingerprint for faster check-in? You can do it now, or skip and add it later from their profile.
            </p>
            <div className="mt-5 flex flex-col items-center gap-3">
              <BiometricRegisterButton personId={added.personId} personName={added.name} isRegistered={false} />
              <button onClick={onClose} className="text-sm font-medium text-ink-muted hover:text-ink hover:underline">
                Skip for now
              </button>
            </div>
          </div>
        ) : (
        <form action={formAction} className="space-y-5">
          {isEdit && <input type="hidden" name="id" value={person!.id} />}
          {isYouth && !isEdit && <input type="hidden" name="ageGroup" value={personAge} />}
          {!isEdit && ministryId && <input type="hidden" name="ministryId" value={ministryId} />}

          {/* Full form fields - same as adults: photo, biometric fields, all profile fields */}
          <MemberFormFields fields={formFields} departments={departments} defaults={defaults} />

          {/* Zones, fellowships and any other categories the church has set up */}
          <MemberCategoryFields categories={categories} selected={person?.categoryOptionIds ?? []} />

          {/* Groups: small groups, ministries, committees */}
          <MemberGroupFields groups={groups} selected={person?.groupIds ?? []} />

          {/* Youth-specific: age group selector + school + parent */}
          {isYouth && (
            <div className="border-t border-line pt-4 space-y-4">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-faint">Youth details</h3>
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <Label htmlFor="ageGroup">Age group *</Label>
                  <select id="ageGroup" name="ageGroup" defaultValue={person?.ageGroup ?? personAge} className={selectBase}>
                    <option value="child">Child (under 13)</option>
                    <option value="teen">Teen (13-17)</option>
                  </select>
                </div>
                <div>
                  <Label htmlFor="school">School</Label>
                  <input id="school" name="school" defaultValue={person?.school ?? ""} placeholder="e.g. Accra Academy" className={inputBase} />
                </div>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <Label htmlFor="grade">Grade / Class</Label>
                  <input id="grade" name="grade" defaultValue={person?.grade ?? ""} placeholder="e.g. JHS 2" className={inputBase} />
                </div>
                <div>
                  <Label htmlFor="parentId">Assign parent (church member)</Label>
                  <ParentSelect parentId={person?.parentId ?? null} parentName={person?.parentName ?? null} noneLabel="- Select a member -" />
                </div>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <Label htmlFor="guardianName">Or guardian name</Label>
                  <input id="guardianName" name="guardianName" defaultValue={person?.guardianName ?? ""} placeholder="Full name" className={inputBase} />
                </div>
                <div>
                  <Label htmlFor="guardianPhone">Guardian phone</Label>
                  <PhoneInput id="guardianPhone" name="guardianPhone" defaultValue={person?.guardianPhone ?? ""} />
                </div>
              </div>
            </div>
          )}

          {isEdit && (
            <div>
              <Label htmlFor="memberId">Member ID</Label>
              <input
                id="memberId"
                name="memberId"
                defaultValue={person?.memberId ?? ""}
                placeholder="e.g. GBC-0001"
                className="flex h-11 w-full rounded-xl border border-line bg-surface px-3.5 font-mono text-sm focus-visible:border-primary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/25"
              />
              <p className="mt-1 text-xs text-ink-faint">Must be unique. Leave as-is unless you need to renumber.</p>
            </div>
          )}

          {/* Leadership label - adults only */}
          {!isYouth && (
            <>
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <Label htmlFor="leaderTitle">Leadership label</Label>
                  <select id="leaderTitle" name="leaderTitle" value={titleChoice} onChange={(e) => setTitleChoice(e.target.value)} className={selectBase}>
                    <option value="">None</option>
                    {titleOptions.map((t) => <option key={t} value={t}>{t}</option>)}
                    <option value="__new__">Add a new title...</option>
                  </select>
                  {titleChoice === "__new__" && (
                    <input name="leaderTitleNew" maxLength={40} autoFocus placeholder="For example: Women's Ministry Director" className={cn(inputBase, "mt-2")} aria-label="New leadership title" />
                  )}
                  <p className="mt-1 text-xs text-ink-faint">Displayed on profiles and listings. Change the list on the Leaders page.</p>
                </div>
                <div className="flex items-end pb-1">
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" name="featured" value="true" defaultChecked={person?.featured ?? false} className="size-4 rounded border-line accent-primary" />
                    Featured on dashboard
                  </label>
                </div>
              </div>

              <div>
                <Label htmlFor="status">Membership status</Label>
                <select id="status" name="status" defaultValue={person?.status ?? "active"} className={selectBase}>
                  <option value="active">Active member</option>
                  <option value="inactive">Inactive</option>
                  {/* "Visitor" is deliberately not offered here. A visitor belongs in Visitors, where their
                      visit date, purpose and follow-ups live. Choosing it here used to create a person who
                      never appeared in the Visitors list. Existing visitors keep the option so saving an
                      older record doesn't silently reclassify them. */}
                  {person?.status === "visitor" && <option value="visitor">Visitor</option>}
                </select>
                <p className="mt-1 text-xs text-ink-faint">
                  Adding someone who just visited? Use <b>Visitors</b> instead, so their visit date, purpose and follow-up are recorded.
                </p>
              </div>
            </>
          )}

          {!isEdit && addResult?.error && (
            <div role="alert" className="rounded-xl border border-danger/30 bg-danger/5 px-4 py-3 text-sm text-danger">{addResult.error}</div>
          )}
          <div className="flex gap-2 border-t border-line pt-4">
            <Button type="button" variant="secondary" className="flex-1" onClick={onClose}>Cancel</Button>
            <SubmitButton className="flex-1" pendingLabel={isEdit ? "Saving…" : "Adding…"} successMessage={isEdit ? "Changes saved" : undefined}>
              {isEdit ? "Save changes" : title}
            </SubmitButton>
          </div>
          {isEdit && <OnFormComplete onComplete={onClose} />}
        </form>
        )}
      </div>
    </>
  );
}

function DetailRow({ icon: Icon, value }: { icon: typeof Phone; value: string }) {
  return (
    <div className="flex items-center gap-3 rounded-lg px-1 py-2 text-sm transition-colors hover:bg-surface-2/50">
      <span className="grid size-8 place-items-center rounded-lg bg-surface-2/60">
        <Icon className="size-3.5 text-ink-faint" />
      </span>
      <span className="text-ink-muted">{value}</span>
    </div>
  );
}

function DateBox({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-line bg-surface-2/40 p-3">
      <div className="text-xs text-ink-faint">{label}</div>
      <div className="text-sm font-medium">{value}</div>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="mt-6 border-t border-line pt-5">
      <h3 className="mb-3 text-xs font-semibold uppercase tracking-wide text-ink-faint">{title}</h3>
      {children}
    </div>
  );
}
