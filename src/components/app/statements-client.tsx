"use client";

import { useServerList } from "@/components/ui/use-server-list";
import { searchDonors, loadStatement } from "@/app/actions/statements";
import type { DonorRow, StatementDetail } from "@/lib/data/statements";
import { Spinner } from "@/components/ui/spinner";
import { useState, useRef, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Search, FileText, Printer, ChevronRight, ArrowLeft, HandCoins } from "lucide-react";

import { escapeHtml } from "@/lib/html";
function formatGHS(n: number) {
  return new Intl.NumberFormat("en-GH", { style: "currency", currency: "GHS" }).format(n);
}

export function StatementsClient({
  initial,
  year,
  thisYear,
  churchName,
  churchAddress,
}: {
  initial: { rows: DonorRow[]; total: number; page: number };
  year: number;
  thisYear: number;
  churchName: string;
  churchAddress: string;
}) {
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<StatementDetail | null>(null);
  const [opening, setOpening] = useState(false);
  const printRef = useRef<HTMLDivElement>(null);

  const list = useServerList<DonorRow, { year: number }>({ initial, query: search, filters: { year }, fetchPage: searchDonors });
  const router = useRouter();
  const [changing, startYear] = useTransition();

  async function openDonor(id: string) {
    if (opening) return;
    setOpening(true);
    try {
      const full = await loadStatement(id, year);
      if (full) setSelected(full);
    } catch {
      // Could not load the statement: stay on the list.
    } finally {
      setOpening(false);
    }
  }

  const handlePrint = () => {
    if (!printRef.current) return;
    const w = window.open("", "_blank");
    if (!w) return;
    w.document.write(`
      <html><head><title>Giving Statement - ${escapeHtml(selected?.name)}</title>
      <style>
        body { font-family: system-ui, sans-serif; padding: 40px; max-width: 700px; margin: 0 auto; color: #1c1a16; }
        h1 { font-size: 20px; margin-bottom: 4px; }
        h2 { font-size: 16px; margin-top: 24px; }
        .meta { color: #6b6560; font-size: 13px; }
        table { width: 100%; border-collapse: collapse; margin-top: 12px; font-size: 13px; }
        th, td { padding: 8px 12px; text-align: left; border-bottom: 1px solid #e5e0db; }
        th { background: #faf8f4; font-weight: 600; }
        .total { font-weight: 700; font-size: 15px; }
        .footer { margin-top: 40px; font-size: 11px; color: #a09890; border-top: 1px solid #e5e0db; padding-top: 16px; }
        @media print { body { padding: 20px; } }
      </style></head><body>
      ${printRef.current.innerHTML}
      </body></html>
    `);
    w.document.close();
    w.print();
  };

  if (selected) {
    return (
      <div className="mt-5">
        <button
          onClick={() => setSelected(null)}
          className="mb-4 flex items-center gap-1 text-sm text-ink-muted hover:text-ink"
        >
          <ArrowLeft className="size-4" /> Back to all donors
        </button>

        <div className="flex items-center justify-between gap-3">
          <h2 className="text-lg font-bold">{selected.name} - {year} Statement</h2>
          <Button size="sm" variant="secondary" onClick={handlePrint}>
            <Printer className="size-4" /> Print
          </Button>
        </div>

        <div ref={printRef}>
          <div style={{ marginBottom: 24 }}>
            <h1>{churchName}</h1>
            <p className="meta">{churchAddress}</p>
            <h2>Giving Statement - {year}</h2>
            <p className="meta">
              Prepared for: <strong>{selected.name}</strong>
              {selected.memberId && <> (ID: {selected.memberId})</>}
            </p>
            {selected.email && <p className="meta">Email: {selected.email}</p>}
            {selected.phone && <p className="meta">Phone: {selected.phone}</p>}
          </div>

          <h2>Summary by fund</h2>
          <table>
            <thead>
              <tr><th>Fund</th><th style={{ textAlign: "right" }}>Amount</th></tr>
            </thead>
            <tbody>
              {selected.byFund.map((f) => (
                <tr key={f.fund}><td>{f.fund}</td><td style={{ textAlign: "right" }}>{formatGHS(f.amount)}</td></tr>
              ))}
              <tr style={{ borderTop: "2px solid #1c1a16" }}>
                <td className="total">Total</td>
                <td className="total" style={{ textAlign: "right" }}>{formatGHS(selected.total)}</td>
              </tr>
            </tbody>
          </table>

          <h2>Transaction details</h2>
          <table>
            <thead>
              <tr><th>Date</th><th>Fund</th><th>Method</th><th style={{ textAlign: "right" }}>Amount</th></tr>
            </thead>
            <tbody>
              {selected.gifts.map((g) => (
                <tr key={g.id}>
                  <td>{new Date(g.date).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}</td>
                  <td>{g.fund}</td>
                  <td>{g.method}</td>
                  <td style={{ textAlign: "right" }}>{formatGHS(g.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>

          {/* Signed by the treasurer and the pastor, the same two lines as the levies statement. Inline styles so it
              looks the same on screen and in the print window. */}
          <div style={{ display: "flex", gap: 48, marginTop: 56, breakInside: "avoid", pageBreakInside: "avoid" }}>
            {["Treasurer", "Pastor"].map((role) => (
              <div key={role} style={{ flex: 1 }}>
                <div style={{ borderBottom: "1px solid #1c1a16", height: 40 }} />
                <p style={{ margin: "6px 0 0", fontSize: 13, fontWeight: 600 }}>{role}</p>
                <p style={{ margin: "2px 0 0", fontSize: 11, color: "#6b6560" }}>Name, signature and date</p>
              </div>
            ))}
          </div>

          <div className="footer">
            <p>This statement was generated by {churchName} using WorshipHQ.</p>
            <p>{selected.giftCount} transaction{selected.giftCount !== 1 ? "s" : ""} totalling {formatGHS(selected.total)} for the period Jan 1 - Dec 31, {year}.</p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="mt-5 space-y-4">
      <div className="flex items-center gap-2">
        <label htmlFor="st-year" className="text-sm font-medium text-ink">Year</label>
        <select id="st-year" value={year} disabled={changing} onChange={(e) => { const y = e.target.value; startYear(() => router.push(`/app/giving/statements?year=${y}`)); }}
          className="h-10 rounded-xl border border-line bg-surface px-3 text-sm text-ink">
          {Array.from({ length: thisYear - 1980 + 1 }, (_, i) => thisYear - i).map((y) => <option key={y} value={y}>{y}</option>)}
        </select>
        {changing && <span className="inline-flex items-center gap-2 text-sm text-ink-muted"><Spinner className="size-4" /> Opening that year…</span>}
      </div>
      <div className="relative">
        <Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-faint" />
        <Input
          placeholder="Search donors by name, phone or ID..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="pl-10 pr-10"
        />
        {list.spinner}
      </div>

      {list.rows.length === 0 ? (
        <Card className="p-12 text-center">
          <FileText className="mx-auto size-10 text-ink-faint" />
          <p className="mt-3 text-sm text-ink-muted">
            {search ? "No donors match your search." : "No giving records for this year yet."}
          </p>
        </Card>
      ) : (
        <div className="space-y-1">
          {list.rows.map((d) => (
            <button
              key={d.id}
              onClick={() => openDonor(d.id)}
              className="flex w-full items-center gap-3 rounded-xl px-3 py-3 text-left hover:bg-surface-2"
            >
              <div className="flex size-10 items-center justify-center rounded-xl bg-brand/10">
                <HandCoins className="size-5 text-brand" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">{d.name}</p>
                <div className="flex flex-wrap gap-x-3 text-xs text-ink-muted">
                  {d.memberId && <span>{d.memberId}</span>}
                  <span>{d.giftCount} gift{d.giftCount !== 1 ? "s" : ""}</span>
                  {d.fundCount > 1 && (
                    <span>{d.fundCount} funds</span>
                  )}
                </div>
              </div>
              <div className="text-right">
                <p className="text-sm font-bold text-brand">{formatGHS(d.total)}</p>
              </div>
              <ChevronRight className="size-4 text-ink-faint" />
            </button>
          ))}
        </div>
      )}
      {list.pager}
      {opening && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/20" role="status" aria-live="polite">
          <div className="flex items-center gap-2 rounded-xl border border-line bg-surface px-4 py-3 text-sm text-ink shadow-lg"><Spinner className="size-4" /> Opening statement...</div>
        </div>
      )}
    </div>
  );
}
