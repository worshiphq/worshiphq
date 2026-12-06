"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "@/components/ui/app-link";
import { Plus, ChevronLeft, ChevronRight, Pencil, Trash2, ArrowDownRight, ArrowUpRight, Receipt } from "lucide-react";
import { Sheet, BusyButton, FormError, F, Select, money, fmtDate, ymdOf, todayYmd } from "@/components/app/shared/kit";
import { ReceiptInput } from "@/components/app/expenses/receipt-input";
import { Input, Textarea } from "@/components/ui/input";
import { createMoneyOut, updateMoneyOut, deleteMoneyOut } from "@/app/actions/money-out";

const METHODS = [
  { value: "", label: "Not recorded" },
  { value: "cash", label: "Cash" },
  { value: "momo", label: "MoMo" },
  { value: "bank", label: "Bank" },
  { value: "cheque", label: "Cheque" },
  { value: "card", label: "Card" },
];
const methodLabel = (k: string | null) => METHODS.find((m) => m.value === (k ?? ""))?.label ?? k;

export interface MoneyOutRow {
  id: string; description: string; amount: number; category: string; date: string;
  paymentMethod: string | null; receiptUrl: string | null; accountId: string | null; notes: string | null;
  createdByName: string | null; fromElsewhere: boolean;
}

export function MoneyOutClient({
  rows, spent, given, accounts, categories, month, monthLabel, prevMonth, nextMonth, canWrite, canDelete,
}: {
  rows: MoneyOutRow[]; spent: number; given: number;
  accounts: { id: string; name: string }[]; categories: string[];
  month: string; monthLabel: string; prevMonth: string; nextMonth: string | null;
  canWrite: boolean; canDelete: boolean;
}) {
  const router = useRouter();
  const [editing, setEditing] = useState<MoneyOutRow | "new" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const net = given - spent;
  const monthHref = (m: string) => `/app/money-out?month=${m}`;

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const fd = new FormData(e.currentTarget);
    setBusy(true); setError(null);
    try {
      const res = editing && editing !== "new" ? await updateMoneyOut(fd) : await createMoneyOut(fd);
      if (!res.ok) { setError(res.error ?? "That did not save."); return; }
      setEditing(null);
      router.refresh();
    } catch (err) {
      setError((err as Error)?.message ?? "Something went wrong.");
    } finally {
      setBusy(false);
    }
  }

  async function onDelete(row: MoneyOutRow) {
    if (busy) return;
    if (!window.confirm(`Delete "${row.description}" (${money(row.amount, true)})? This cannot be undone.`)) return;
    const fd = new FormData();
    fd.set("id", row.id);
    setBusy(true);
    try {
      const res = await deleteMoneyOut(fd);
      if (!res.ok) { window.alert(res.error ?? "That could not be deleted."); return; }
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  const stats = [
    { label: "Given this month", value: given, tone: "text-success", icon: ArrowUpRight },
    { label: "Spent this month", value: spent, tone: "text-danger", icon: ArrowDownRight },
    { label: "Left over", value: net, tone: net < 0 ? "text-danger" : "text-ink", icon: null },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight">Money out</h1>
          <p className="mt-1 text-sm text-ink-muted">A simple record of what your church spends. Money coming in lives in Giving.</p>
        </div>
        {canWrite && (
          <button onClick={() => { setError(null); setEditing("new"); }} className="inline-flex items-center gap-2 rounded-xl bg-primary px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-primary-bright">
            <Plus className="size-4" /> Add money out
          </button>
        )}
      </div>

      {/* In vs out, so a church sees both sides at a glance. */}
      <div className="rounded-2xl border border-line bg-surface p-4 sm:p-5">
        <div className="mb-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-1">
            <Link href={monthHref(prevMonth)} aria-label="Previous month" className="grid size-8 place-items-center rounded-lg text-ink-muted hover:bg-surface-2"><ChevronLeft className="size-4" /></Link>
            <span className="min-w-[8.5rem] text-center text-sm font-semibold">{monthLabel}</span>
            {nextMonth
              ? <Link href={monthHref(nextMonth)} aria-label="Next month" className="grid size-8 place-items-center rounded-lg text-ink-muted hover:bg-surface-2"><ChevronRight className="size-4" /></Link>
              : <span className="grid size-8 place-items-center text-ink-faint/40"><ChevronRight className="size-4" /></span>}
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          {stats.map((s) => (
            <div key={s.label} className="rounded-xl border border-line-soft bg-surface-2/40 p-3.5">
              <div className="flex items-center gap-1.5 text-xs text-ink-muted">{s.icon && <s.icon className="size-3.5" />}{s.label}</div>
              <div className={`mt-1 text-xl font-bold tabular-nums ${s.tone}`}>{money(s.value, true)}</div>
            </div>
          ))}
        </div>
      </div>

      {/* The list */}
      {rows.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-line py-16 text-center">
          <Receipt className="mx-auto size-8 text-ink-faint/50" />
          <p className="mt-3 text-sm font-medium text-ink">Nothing spent in {monthLabel}</p>
          <p className="mt-1 text-sm text-ink-muted">Record what your church pays out so your giving and spending stay in one place.</p>
          {canWrite && <button onClick={() => { setError(null); setEditing("new"); }} className="mt-4 inline-flex items-center gap-2 rounded-xl border border-line px-4 py-2 text-sm font-semibold hover:bg-surface-2"><Plus className="size-4" /> Add money out</button>}
        </div>
      ) : (
        <div className="overflow-hidden rounded-2xl border border-line">
          <table className="w-full text-sm">
            <thead className="border-b border-line bg-surface-2/40 text-left text-xs text-ink-faint">
              <tr>
                <th className="px-4 py-2.5 font-medium">What for</th>
                <th className="hidden px-4 py-2.5 font-medium sm:table-cell">Date</th>
                <th className="hidden px-4 py-2.5 font-medium sm:table-cell">Paid by</th>
                <th className="px-4 py-2.5 text-right font-medium">Amount</th>
                {canWrite && <th className="px-2 py-2.5" aria-label="Actions" />}
              </tr>
            </thead>
            <tbody className="divide-y divide-line-soft">
              {rows.map((r) => {
                const editable = canWrite && !r.fromElsewhere;
                return (
                  <tr key={r.id} className="hover:bg-surface-2/40">
                    <td className="px-4 py-3">
                      <div className="font-medium text-ink">{r.description}</div>
                      <div className="text-xs text-ink-faint">{r.category}{r.fromElsewhere ? " · from another screen" : ""}<span className="sm:hidden"> · {fmtDate(r.date, false)}</span></div>
                    </td>
                    <td className="hidden px-4 py-3 text-ink-muted sm:table-cell">{fmtDate(r.date)}</td>
                    <td className="hidden px-4 py-3 text-ink-muted sm:table-cell">{methodLabel(r.paymentMethod)}</td>
                    <td className="px-4 py-3 text-right font-semibold tabular-nums text-danger">{money(r.amount, true)}</td>
                    {canWrite && (
                      <td className="px-2 py-3">
                        <div className="flex items-center justify-end gap-1">
                          {editable && <button onClick={() => { setError(null); setEditing(r); }} aria-label="Edit" className="grid size-8 place-items-center rounded-lg text-ink-muted hover:bg-surface-2 hover:text-ink"><Pencil className="size-4" /></button>}
                          {editable && canDelete && <button onClick={() => onDelete(r)} aria-label="Delete" className="grid size-8 place-items-center rounded-lg text-ink-muted hover:bg-danger/10 hover:text-danger"><Trash2 className="size-4" /></button>}
                        </div>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
          {rows.length >= 100 && <p className="border-t border-line bg-surface-2/30 px-4 py-2 text-center text-xs text-ink-faint">Showing the most recent 100 in {monthLabel}.</p>}
        </div>
      )}

      {canWrite && editing && (
        <Sheet open onClose={() => !busy && setEditing(null)} busy={busy} title={editing === "new" ? "Add money out" : "Edit money out"} description="What the money was for, and how much.">
          <form key={editing === "new" ? "new" : editing.id} onSubmit={onSubmit} className="space-y-4">
            {editing !== "new" && <input type="hidden" name="id" value={editing.id} />}
            <F label="What was it for?" htmlFor="mo-desc">
              <Input id="mo-desc" name="description" required maxLength={300} defaultValue={editing === "new" ? "" : editing.description} placeholder="e.g. Chairs for the hall" />
            </F>
            <div className="grid gap-4 sm:grid-cols-2">
              <F label="Amount" htmlFor="mo-amt">
                <div className="relative">
                  <Input id="mo-amt" name="amount" numeric="decimal" required defaultValue={editing === "new" ? "" : String(editing.amount)} placeholder="0.00" className="pl-3" />
                </div>
              </F>
              <F label="Date" htmlFor="mo-date">
                <Input id="mo-date" name="date" type="date" defaultValue={editing === "new" ? todayYmd() : ymdOf(editing.date)} />
              </F>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <F label="Category" htmlFor="mo-cat">
                <Select id="mo-cat" name="category" defaultValue={editing === "new" ? categories[0] : editing.category} options={categories.map((c) => ({ value: c, label: c }))} />
              </F>
              <F label="Paid by" htmlFor="mo-method">
                <Select id="mo-method" name="paymentMethod" defaultValue={editing === "new" ? "" : editing.paymentMethod ?? ""} options={METHODS} />
              </F>
            </div>
            {accounts.length > 0 && (
              <F label="From account" htmlFor="mo-acct" hint="Optional - which account the money left.">
                <Select id="mo-acct" name="accountId" defaultValue={editing === "new" ? "" : editing.accountId ?? ""} options={[{ value: "", label: "Not set" }, ...accounts.map((a) => ({ value: a.id, label: a.name }))]} />
              </F>
            )}
            <ReceiptInput initial={editing === "new" ? null : editing.receiptUrl} label="Receipt (optional)" />
            <F label="Note" htmlFor="mo-note" hint="Optional.">
              <Textarea id="mo-note" name="notes" rows={2} maxLength={1000} defaultValue={editing === "new" ? "" : editing.notes ?? ""} className="min-h-0" />
            </F>
            <FormError error={error} />
            <div className="flex justify-end gap-2 pt-1">
              <button type="button" onClick={() => setEditing(null)} disabled={busy} className="rounded-xl border border-line px-4 py-2.5 text-sm font-medium hover:bg-surface-2 disabled:opacity-50">Cancel</button>
              <BusyButton busy={busy} variant="primary">{editing === "new" ? "Save" : "Save changes"}</BusyButton>
            </div>
          </form>
        </Sheet>
      )}
    </div>
  );
}
