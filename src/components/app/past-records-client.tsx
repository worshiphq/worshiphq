"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CalendarDays, CalendarRange, ChevronLeft, ChevronRight, Info, Loader2, Plus, Receipt, Save, Search, Users2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input, Label } from "@/components/ui/input";
import { useFeedback } from "@/components/ui/feedback";
import { FormError, inputCls, money } from "@/components/app/shared/kit";
import { cn } from "@/lib/utils";
import { PAST_MIN_YEAR, isYmd, monthsOf, parseAmount, parsePaste, weekdaysInMonth } from "@/lib/past-records/shared";
import { addPastFund, loadPastExpenses, loadPastMembers, loadPastMonths, loadPastServices, savePastExpenses, savePastMembers, savePastTotals } from "@/app/actions/past-records";

type Tab = "service" | "month" | "member" | "expense";
interface Axis { id: string; label: string; sub?: string | null }
interface Grid { cells: Record<string, number>; already: Record<string, number> }

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const monthName = (ym: string) => `${MONTHS[Number(ym.slice(5)) - 1]} ${ym.slice(0, 4)}`;
const dayLabel = (ymd: string) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
const id = (row: string, col: string) => `${row}|${col}`;
const show = (n: number | undefined) => (n === undefined ? "" : String(n));

const TABS: { key: Tab; label: string; hint: string; icon: typeof CalendarDays; spend?: boolean }[] = [
  { key: "service", label: "By service", hint: "One total for each fund, for every service day. Best for this year.", icon: CalendarDays },
  { key: "month", label: "By month", hint: "One total for each fund, for the whole month. Best for older years.", icon: CalendarRange },
  { key: "member", label: "By member", hint: "What each member gave each month, so their giving statement is complete.", icon: Users2 },
  { key: "expense", label: "Spending", hint: "What the church spent each month, by category.", icon: Receipt, spend: true },
];

export function PastRecordsClient({ today, funds: initialFunds, services, accounts, categories: initialCategories, first, giving, spending, canGive, canSpend }: {
  today: string; funds: { id: string; name: string }[]; services: { name: string; weekday: number }[]; accounts: { id: string; name: string }[]; categories: string[];
  first: Grid; giving: boolean; spending: boolean; canGive: boolean; canSpend: boolean;
}) {
  const { toast } = useFeedback();
  const thisYear = Number(today.slice(0, 4));
  const tabs = TABS.filter((t) => (t.spend ? spending : giving));
  const [tab, setTab] = useState<Tab>(tabs[0].key);
  const [year, setYear] = useState(thisYear);
  const [month, setMonth] = useState(Number(today.slice(5, 7)));
  const [weekday, setWeekday] = useState(services[0]?.weekday ?? 0);
  const [service, setService] = useState("");
  const [extraDates, setExtraDates] = useState<string[]>([]);
  const [funds, setFunds] = useState(initialFunds);
  const [fundCols, setFundCols] = useState<string[]>(() => {
    const main = initialFunds.filter((f) => /tithe|offer|thanks/i.test(f.name)).map((f) => f.id);
    return (main.length ? main : initialFunds.map((f) => f.id)).slice(0, 4);
  });
  const [memberFund, setMemberFund] = useState(() => (initialFunds.find((f) => /tithe/i.test(f.name)) ?? initialFunds[0])?.id ?? "");
  const [categories, setCategories] = useState(initialCategories);
  const [catCols, setCatCols] = useState<string[]>(() => initialCategories.slice(0, 5).map((c) => c.toLowerCase()));
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [people, setPeople] = useState<{ rows: Axis[]; total: number; pages: number }>({ rows: [], total: 0, pages: 1 });
  const [grid, setGrid] = useState<Grid>(first);
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [balance, setBalance] = useState<"history" | "account">("history");
  const [accountId, setAccountId] = useState(accounts[0]?.id ?? "");
  const [method, setMethod] = useState("Cash");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);
  const started = useRef(false);

  const ym = `${year}-${String(month).padStart(2, "0")}`;
  const canWrite = tab === "expense" ? canSpend : canGive;

  // ── What has been typed and not saved ──
  const dirty = useMemo(() => Object.entries(typed).filter(([k, v]) => parseAmount(v) !== (grid.cells[k] ?? null)), [typed, grid]);
  const bad = dirty.filter(([, v]) => parseAmount(v) === undefined).length;
  useEffect(() => {
    if (!dirty.length) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty.length]);
  /** Moving to another month, year or tab would drop what was typed, so ask first. */
  const leave = (go: () => void) => {
    if (saving) return;
    if (dirty.length && !window.confirm(`You have ${dirty.length} amount${dirty.length === 1 ? "" : "s"} not saved yet. Leave without saving?`)) return;
    setTyped({});
    setError(null);
    go();
  };
  const goYear = (y: number) => leave(() => { setYear(y); if (y === thisYear) setMonth((m) => Math.min(m, Number(today.slice(5, 7)))); });

  useEffect(() => { const t = setTimeout(() => { setQuery(search.trim()); setPage(1); }, 350); return () => clearTimeout(t); }, [search]);

  const load = useCallback(async () => {
    const n = ++seq.current;
    setLoading(true);
    try {
      if (tab === "member") {
        const r = await loadPastMembers({ year, fundId: memberFund, search: query, page });
        if (n !== seq.current) return;
        setPeople({ rows: r.people.map((p) => ({ id: p.id, label: p.name, sub: p.memberId })), total: r.total, pages: r.pages });
        setGrid({ cells: r.cells, already: r.already });
        return;
      }
      const r = tab === "service" ? await loadPastServices(ym, service) : tab === "month" ? await loadPastMonths(year) : await loadPastExpenses(year);
      if (n === seq.current) setGrid(r);
    } catch {
      if (n === seq.current) setError("These records could not be loaded. Check your connection and try again.");
    } finally {
      if (n === seq.current) setLoading(false);
    }
  }, [tab, year, ym, service, memberFund, query, page]);
  useEffect(() => {
    // The first view came with the page.
    if (!started.current) { started.current = true; if (tab === "service") return; }
    void load();
  }, [load, tab]);

  // ── Rows and columns of the grid ──
  // Columns that already hold amounts are always shown, so nothing saved is ever hidden.
  const filled = useMemo(() => new Set(Object.keys(grid.cells).map((k) => k.slice(k.indexOf("|") + 1))), [grid]);
  const fundAxis = funds.filter((f) => fundCols.includes(f.id) || filled.has(f.id)).map((f): Axis => ({ id: f.id, label: f.name }));
  const catName = (key: string) => categories.find((c) => c.toLowerCase() === key) ?? key;
  const catAxis = [...new Set([...catCols, ...(tab === "expense" ? filled : [])])].map((c): Axis => ({ id: c, label: catName(c) }));
  const months = monthsOf(year, today);
  const serviceDates = [...new Set([
    ...weekdaysInMonth(ym, weekday, today),
    ...extraDates,
    ...Object.keys(grid.cells).map((k) => k.split("|")[0]),
    ...dirty.map(([k]) => k.split("|")[0]), // changing the service day never hides what was typed
  ])].filter((d) => isYmd(d) && d.startsWith(ym)).sort();
  const rows: Axis[] = tab === "service" ? serviceDates.map((d) => ({ id: d, label: dayLabel(d) }))
    : tab === "member" ? people.rows
    : months.map((m) => ({ id: m, label: MONTHS[Number(m.slice(5)) - 1] }));
  const cols: Axis[] = tab === "member" ? months.map((m) => ({ id: m, label: MONTHS[Number(m.slice(5)) - 1].slice(0, 3) })) : tab === "expense" ? catAxis : fundAxis;

  const valueOf = (r: string, c: string) => typed[id(r, c)] ?? show(grid.cells[id(r, c)]);
  const num = (r: string, c: string) => parseAmount(valueOf(r, c)) ?? 0;
  const colTotal = (c: string) => rows.reduce((s, r) => s + num(r.id, c), 0);
  const grand = cols.reduce((s, c) => s + colTotal(c.id), 0);
  const type = (r: string, c: string, v: string) => setTyped((t) => ({ ...t, [id(r, c)]: v }));

  /** A block copied from Excel fills the boxes from the one it is pasted into. */
  const paste = (e: React.ClipboardEvent, ri: number, ci: number) => {
    const block = parsePaste(e.clipboardData.getData("text"));
    if (block.length === 1 && block[0].length === 1) return;
    e.preventDefault();
    const next: Record<string, string> = {};
    let dropped = 0;
    block.forEach((line, i) => line.forEach((v, j) => {
      const r = rows[ri + i], c = cols[ci + j];
      if (r && c) next[id(r.id, c.id)] = v; else if (v) dropped++;
    }));
    const n = Object.keys(next).length;
    setTyped((t) => ({ ...t, ...next }));
    toast(dropped ? `${n} boxes filled. ${dropped} did not fit in this table.` : `${n} boxes filled. Check them, then save.`, dropped ? "error" : "success");
  };
  const keys = (e: React.KeyboardEvent, ri: number, ci: number) => {
    const move = e.key === "Enter" || e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (!move) return;
    e.preventDefault();
    document.querySelector<HTMLInputElement>(`[data-cell="${ri + move}-${ci}"]`)?.focus();
  };

  async function save() {
    if (bad) { setError("Some boxes are not amounts. They are marked in red."); return; }
    if (balance === "account" && !accountId) { setError("Choose which account this money belongs to."); return; }
    setSaving(true);
    setError(null);
    const mode = { balance, accountId: balance === "account" ? accountId : null, method };
    const cells = dirty.map(([k, v]) => {
      const at = k.indexOf("|"), col = k.slice(at + 1);
      return { row: k.slice(0, at), col: tab === "expense" ? catName(col) : col, amount: parseAmount(v) ?? null };
    });
    try {
      const r = tab === "member" ? await savePastMembers({ fundId: memberFund, cells, ...mode })
        : tab === "expense" ? await savePastExpenses({ cells, ...mode })
        : await savePastTotals({ kind: tab === "month" ? "month" : "service", service, cells, ...mode });
      if (!r.ok) { setError(r.error); return; }
      // Keep what was saved on screen; a fresh copy from the server follows.
      setGrid((g) => {
        const next = { ...g.cells };
        for (const [k, v] of dirty) { const n = parseAmount(v); if (n) next[k] = n; else delete next[k]; }
        return { ...g, cells: next };
      });
      setTyped({});
      toast(`${r.saved} record${r.saved === 1 ? "" : "s"} saved${r.removed ? `, ${r.removed} cleared` : ""}.`, "success");
      void load();
    } catch {
      setError("That did not save. Check your connection and press Save again: nothing will be entered twice.");
    } finally {
      setSaving(false);
    }
  }

  const anyAlready = rows.some((r) => grid.already[r.id]);
  return (
    <div className="space-y-5">
      <div role="tablist" aria-label="How to enter past records" className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        {tabs.map((t) => (
          <button key={t.key} role="tab" aria-selected={tab === t.key} type="button"
            onClick={() => tab !== t.key && leave(() => { setGrid({ cells: {}, already: {} }); setTab(t.key); })}
            className={cn("rounded-2xl border p-3.5 text-left transition-colors", tab === t.key ? "border-primary bg-primary/10" : "border-line bg-surface hover:bg-surface-2")}>
            <span className="flex items-center gap-2 text-sm font-semibold text-ink"><t.icon className="size-4 text-primary" aria-hidden /> {t.label}</span>
            <span className="mt-1 hidden text-xs text-ink-muted sm:block">{t.hint}</span>
          </button>
        ))}
      </div>

      <Card className="p-4 sm:p-5">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <Label htmlFor="pr-year">Year</Label>
            <div className="flex items-center gap-1.5">
              <Button type="button" variant="secondary" size="sm" aria-label="Year before" disabled={year <= PAST_MIN_YEAR} onClick={() => goYear(year - 1)}><ChevronLeft className="size-4" /></Button>
              <select id="pr-year" value={year} onChange={(e) => goYear(Number(e.target.value))} className={inputCls}>
                {Array.from({ length: thisYear - PAST_MIN_YEAR + 1 }, (_, i) => thisYear - i).map((y) => <option key={y} value={y}>{y}</option>)}
              </select>
              <Button type="button" variant="secondary" size="sm" aria-label="Year after" disabled={year >= thisYear} onClick={() => goYear(year + 1)}><ChevronRight className="size-4" /></Button>
            </div>
          </div>
          {tab === "service" && (
            <>
              <div>
                <Label htmlFor="pr-month">Month</Label>
                <select id="pr-month" value={month} onChange={(e) => { const m = Number(e.target.value); leave(() => setMonth(m)); }} className={inputCls}>
                  {months.map((m) => <option key={m} value={Number(m.slice(5))}>{MONTHS[Number(m.slice(5)) - 1]}</option>)}
                </select>
              </div>
              <div>
                <Label htmlFor="pr-day">Service day</Label>
                <select id="pr-day" value={weekday} onChange={(e) => setWeekday(Number(e.target.value))} className={inputCls}>
                  {WEEKDAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}
                </select>
              </div>
              <div>
                <Label htmlFor="pr-svc">Which service?</Label>
                <select id="pr-svc" value={service} onChange={(e) => { const v = e.target.value; leave(() => setService(v)); }} className={inputCls}>
                  <option value="">All services that day together</option>
                  {[...new Set(services.map((s) => s.name))].map((s) => <option key={s} value={s}>{s}</option>)}
                </select>
              </div>
            </>
          )}
          {tab === "member" && (
            <>
              <div>
                <Label htmlFor="pr-fund">Fund</Label>
                <select id="pr-fund" value={memberFund} onChange={(e) => { const v = e.target.value; leave(() => setMemberFund(v)); }} className={inputCls}>
                  {funds.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                </select>
              </div>
              <div className="sm:col-span-2">
                <Label htmlFor="pr-q">Find a member</Label>
                <div className="relative">
                  <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-faint" aria-hidden />
                  <Input id="pr-q" className="pl-9" value={search} disabled={dirty.length > 0} placeholder={dirty.length ? "Save these amounts first" : "Name, phone or member ID"} onChange={(e) => setSearch(e.target.value)} />
                </div>
              </div>
            </>
          )}
        </div>

        <div className="relative mt-4">
          {loading && (
            <div className="absolute inset-0 z-20 grid place-items-center rounded-xl bg-surface/70">
              <span className="inline-flex items-center gap-2 text-sm text-ink-muted"><Loader2 className="size-4 animate-spin" /> Loading records…</span>
            </div>
          )}
          {rows.length === 0 || cols.length === 0 ? (
            <p className="rounded-xl border border-dashed border-line px-4 py-10 text-center text-sm text-ink-muted">
              {tab === "member" && !funds.length ? "Add a fund in By service first, for example Tithes."
                : cols.length === 0 ? "Add a column below to start."
                : tab === "member" ? "No members match."
                : tab === "service" ? `No ${WEEKDAYS[weekday]} has passed yet in ${monthName(ym)}. Pick another month, or add a date below.`
                : "Nothing to show for this year."}
            </p>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-line">
              <table className="w-full border-separate border-spacing-0 text-sm">
                <thead>
                  <tr className="bg-surface-2 text-left text-xs text-ink-muted">
                    <th scope="col" className="sticky left-0 z-10 min-w-28 border-b border-r border-line bg-surface-2 px-3 py-2.5 font-semibold">{tab === "service" ? "Date" : tab === "member" ? "Member" : "Month"}</th>
                    {cols.map((c) => <th key={c.id} scope="col" className="min-w-28 border-b border-line px-3 py-2.5 text-right font-semibold">{c.label}</th>)}
                    <th scope="col" className="min-w-28 border-b border-line px-3 py-2.5 text-right font-semibold">Total</th>
                    {anyAlready && <th scope="col" className="min-w-36 border-b border-line px-3 py-2.5 text-right font-semibold">Already in WorshipHQ</th>}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r, ri) => (
                    <tr key={r.id}>
                      <th scope="row" className="sticky left-0 z-10 border-b border-r border-line bg-surface px-3 py-1.5 text-left font-medium text-ink">
                        <span className="block max-w-40 truncate">{r.label}</span>
                        {r.sub && <span className="block text-xs font-normal text-ink-faint">{r.sub}</span>}
                      </th>
                      {cols.map((c, ci) => {
                        const k = id(r.id, c.id), v = valueOf(r.id, c.id), wrong = parseAmount(v) === undefined;
                        const changed = k in typed && parseAmount(v) !== (grid.cells[k] ?? null);
                        return (
                          <td key={c.id} className="border-b border-line p-1">
                            <input
                              data-cell={`${ri}-${ci}`} aria-label={`${c.label}, ${r.label}`} aria-invalid={wrong || undefined}
                              inputMode="decimal" autoComplete="off" placeholder="0" value={v} disabled={!canWrite || saving}
                              onChange={(e) => type(r.id, c.id, e.target.value)} onPaste={(e) => paste(e, ri, ci)} onKeyDown={(e) => keys(e, ri, ci)} onFocus={(e) => e.target.select()}
                              className={cn(
                                "h-10 w-full min-w-24 rounded-lg border bg-surface px-2 text-right text-sm tabular-nums text-ink placeholder:text-ink-faint/50 focus-visible:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30 disabled:opacity-60",
                                wrong ? "border-danger bg-danger/10" : changed ? "border-primary/60 bg-primary/5" : "border-line/60 hover:border-line",
                              )}
                            />
                          </td>
                        );
                      })}
                      <td className="border-b border-line px-3 text-right font-semibold tabular-nums text-ink">{money(cols.reduce((s, c) => s + num(r.id, c.id), 0), true)}</td>
                      {anyAlready && <td className="border-b border-line px-3 text-right tabular-nums text-ink-muted">{grid.already[r.id] ? money(grid.already[r.id], true) : ""}</td>}
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="bg-surface-2 font-semibold text-ink">
                    <th scope="row" className="sticky left-0 z-10 border-r border-line bg-surface-2 px-3 py-2.5 text-left">{tab === "member" ? "This page" : "Total"}</th>
                    {cols.map((c) => <td key={c.id} className="px-3 py-2.5 text-right tabular-nums">{money(colTotal(c.id), true)}</td>)}
                    <td className="px-3 py-2.5 text-right tabular-nums">{money(grand, true)}</td>
                    {anyAlready && <td />}
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
        </div>

        {tab === "member" && people.pages > 1 && (
          <div className="mt-3 flex items-center justify-between gap-3 text-sm text-ink-muted">
            <Button type="button" variant="secondary" size="sm" disabled={page <= 1 || loading} onClick={() => leave(() => setPage(page - 1))}><ChevronLeft className="size-4" /> Prev</Button>
            <span>Page {page} of {people.pages} ({people.total} members)</span>
            <Button type="button" variant="secondary" size="sm" disabled={page >= people.pages || loading} onClick={() => leave(() => setPage(page + 1))}>Next <ChevronRight className="size-4" /></Button>
          </div>
        )}

        {canWrite && tab !== "member" && (
          <div className="mt-4 flex flex-wrap items-end gap-3">
            {tab === "expense" ? (
              <AddColumn
                key="cat" label="Add a spending category"
                options={categories.filter((c) => !catAxis.some((a) => a.id === c.toLowerCase())).map((c) => ({ id: c.toLowerCase(), name: c }))}
                onPick={(c) => setCatCols((x) => [...x, c])}
                onNew={async (name) => {
                  const key = name.toLowerCase();
                  setCategories((x) => (x.some((c) => c.toLowerCase() === key) ? x : [...x, name]));
                  setCatCols((x) => [...new Set([...x, key])]);
                  return null;
                }}
              />
            ) : (
              <AddColumn
                key="fund" label="Add a fund"
                options={funds.filter((f) => !fundAxis.some((a) => a.id === f.id))}
                onPick={(f) => setFundCols((x) => [...x, f])}
                onNew={async (name) => {
                  const r = await addPastFund(name);
                  if (!r.ok) return r.error;
                  setFunds((x) => (x.some((f) => f.id === r.fund.id) ? x : [...x, r.fund]));
                  setFundCols((x) => [...new Set([...x, r.fund.id])]);
                  setMemberFund((m) => m || r.fund.id);
                  return null;
                }}
              />
            )}
            {tab === "service" && <AddDate key={ym} ym={ym} today={today} onAdd={(d) => setExtraDates((x) => [...new Set([...x, d])])} />}
          </div>
        )}
        {anyAlready && (
          <p className="mt-3 flex items-start gap-2 text-xs text-ink-muted">
            <Info className="mt-px size-3.5 shrink-0" aria-hidden />
            <span>&ldquo;Already in WorshipHQ&rdquo; is {tab === "expense" ? "spending" : "giving"} recorded another way for the same {tab === "service" ? "day" : tab === "member" ? "member this year" : "month"}{tab === "month" ? ", for example by service or by member" : ""}. Leave it out here, so it is not counted twice.</span>
          </p>
        )}
      </Card>

      {canWrite ? (
        <Card className="space-y-4 p-4 sm:p-5">
          <fieldset>
            <legend className="text-sm font-semibold text-ink">Should this change your account balances?</legend>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              {([
                ["history", "No, keep my balances as they are", "Right for old money: it was banked or spent long ago, so your balance today already includes it."],
                ["account", tab === "expense" ? "Yes, take it out of an account" : "Yes, add it to an account", "Only if that account started at zero in WorshipHQ and you are entering everything since then."],
              ] as const).map(([v, t, h]) => (
                <label key={v} className={cn("flex cursor-pointer gap-3 rounded-xl border p-3.5", balance === v ? "border-primary bg-primary/10" : "border-line hover:bg-surface-2", v === "account" && !accounts.length && "pointer-events-none opacity-50")}>
                  <input type="radio" name="pr-balance" className="mt-0.5 accent-[var(--color-primary)]" checked={balance === v} onChange={() => setBalance(v)} disabled={v === "account" && !accounts.length} />
                  <span><span className="block text-sm font-medium text-ink">{t}</span><span className="mt-0.5 block text-xs text-ink-muted">{h}</span></span>
                </label>
              ))}
            </div>
          </fieldset>
          {(balance === "account" || tab !== "expense") && (
            <div className="grid gap-3 sm:grid-cols-2">
              {balance === "account" && (
                <div>
                  <Label htmlFor="pr-acc">Account</Label>
                  <select id="pr-acc" value={accountId} onChange={(e) => setAccountId(e.target.value)} className={inputCls}>{accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select>
                </div>
              )}
              {tab !== "expense" && (
                <div>
                  <Label htmlFor="pr-method">Mostly received as</Label>
                  <select id="pr-method" value={method} onChange={(e) => setMethod(e.target.value)} className={inputCls}>
                    <option value="Cash">Cash</option>
                    <option value="MTN_MoMo">Mobile Money</option>
                    <option value="Bank">Bank</option>
                  </select>
                </div>
              )}
            </div>
          )}
        </Card>
      ) : <p className="text-sm text-ink-muted">Your role can see these records but not change them.</p>}

      {canWrite && (
        <div className="sticky bottom-3 z-20 space-y-2 rounded-2xl border border-line bg-elevated p-3 shadow-xl">
          <FormError error={error} />
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-ink-muted" aria-live="polite">
              {dirty.length ? <><b className="text-ink">{dirty.length}</b> change{dirty.length === 1 ? "" : "s"} not saved yet</> : "Type amounts, or paste a block straight from Excel."}
            </p>
            <Button type="button" onClick={save} disabled={!dirty.length || saving}>
              {saving ? <><Loader2 className="size-4 animate-spin" /> Saving records…</> : <><Save className="size-4" /> Save records</>}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

function AddColumn({ label, options, onPick, onNew }: { label: string; options: { id: string; name: string }[]; onPick: (id: string) => void; onNew: (name: string) => Promise<string | null> }) {
  const [making, setMaking] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function make() {
    if (!name.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const e = await onNew(name.trim().slice(0, 60));
      if (e) setError(e); else { setName(""); setMaking(false); }
    } catch {
      setError("That did not save. Try again.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="min-w-56">
      <Label htmlFor="pr-add">{label}</Label>
      {making ? (
        <div className="flex items-center gap-2">
          <Input id="pr-add" autoFocus value={name} placeholder="Type a name" onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void make(); } }} />
          <Button type="button" onClick={make} disabled={busy || !name.trim()}>{busy ? <><Loader2 className="size-4 animate-spin" /> Adding…</> : "Add"}</Button>
          <Button type="button" variant="secondary" onClick={() => setMaking(false)}>Cancel</Button>
        </div>
      ) : (
        <select id="pr-add" value="" onChange={(e) => (e.target.value === "+new" ? setMaking(true) : e.target.value && onPick(e.target.value))} className={inputCls}>
          <option value="">Choose…</option>
          {options.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
          <option value="+new">Something else…</option>
        </select>
      )}
      <FormError error={error} />
    </div>
  );
}

function AddDate({ ym, today, onAdd }: { ym: string; today: string; onAdd: (d: string) => void }) {
  const [d, setD] = useState("");
  const end = new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5)), 0)).toISOString().slice(0, 10);
  const ok = isYmd(d) && d.startsWith(ym) && d <= today;
  return (
    <div>
      <Label htmlFor="pr-date">Add another date this month</Label>
      <div className="flex items-center gap-2">
        <Input id="pr-date" type="date" min={`${ym}-01`} max={end < today ? end : today} value={d} onChange={(e) => setD(e.target.value)} />
        <Button type="button" variant="secondary" disabled={!ok} onClick={() => { onAdd(d); setD(""); }}><Plus className="size-4" /> Add</Button>
      </div>
    </div>
  );
}
