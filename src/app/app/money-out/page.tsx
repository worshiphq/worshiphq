import { PastRecordsLink } from "@/components/app/past-date-hint";
import { redirect } from "next/navigation";
import { requireSession } from "@/lib/auth";
import { hasSection, canEdit } from "@/lib/permissions";
import { db } from "@/lib/db";
import { EXPENSE_CATEGORIES } from "@/lib/assets/categories";
import { MoneyOutClient } from "@/components/app/money-out-client";

export const metadata = { title: "Money out" };

/** Calendar-month bounds (UTC) from a ?month=YYYY-MM param, defaulting to this month. */
function monthBounds(ym?: string) {
  const now = new Date();
  let y = now.getUTCFullYear(), m = now.getUTCMonth();
  if (ym && /^\d{4}-\d{2}$/.test(ym)) {
    const [yy, mm] = ym.split("-").map(Number);
    y = yy; m = mm - 1;
  }
  return { start: new Date(Date.UTC(y, m, 1)), end: new Date(Date.UTC(y, m + 1, 1)), y, m };
}
const ym = (y: number, m: number) => `${y}-${String(m + 1).padStart(2, "0")}`;

export default async function MoneyOutPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await requireSession();
  if (!hasSection(session, "expenses")) redirect("/app");

  // This is the simple log for the lite (Starter) tier. A church with full Expenses uses that page; a church
  // with neither (Free) is sent to upgrade. Demo churches show everything, so they land on full Expenses.
  const locked = session.planLocked ?? [];
  const hasFull = session.isDemo || !locked.includes("expenses");
  const hasLite = session.isDemo || !locked.includes("expenses-lite");
  if (hasFull) redirect("/app/expenses");
  if (!hasLite) redirect("/app/settings?tab=billing");

  const sp = await searchParams;
  const { start, end, y, m } = monthBounds(typeof sp.month === "string" ? sp.month : undefined);
  const now = new Date();
  const atCurrent = y === now.getUTCFullYear() && m === now.getUTCMonth();

  const [rows, spentAgg, givenAgg, accounts] = await Promise.all([
    db.expense.findMany({
      where: { churchId: session.churchId, date: { gte: start, lt: end } },
      orderBy: [{ date: "desc" }, { createdAt: "desc" }],
      take: 100,
      select: {
        id: true, description: true, amount: true, category: true, date: true, paymentMethod: true,
        receiptUrl: true, accountId: true, notes: true, source: true, payrollRunId: true, staffLoanId: true, createdByName: true,
      },
    }),
    db.expense.aggregate({ where: { churchId: session.churchId, date: { gte: start, lt: end } }, _sum: { amount: true } }),
    db.gift.aggregate({ where: { churchId: session.churchId, date: { gte: start, lt: end } }, _sum: { amount: true } }),
    db.churchAccount.findMany({ where: { churchId: session.churchId }, orderBy: [{ isDefault: "desc" }, { name: "asc" }], select: { id: true, name: true } }),
  ]);

  return (
    <>
    <MoneyOutClient
      rows={rows.map((r) => ({
        id: r.id, description: r.description, amount: r.amount, category: r.category, date: r.date.toISOString(),
        paymentMethod: r.paymentMethod, receiptUrl: r.receiptUrl, accountId: r.accountId, notes: r.notes,
        createdByName: r.createdByName,
        // Rows posted by Payroll, Levies, fuel, maintenance, requests belong to those screens - shown here but not editable.
        fromElsewhere: !!(r.source || r.payrollRunId || r.staffLoanId),
      }))}
      spent={Number(spentAgg._sum.amount ?? 0)}
      given={Number(givenAgg._sum.amount ?? 0)}
      accounts={accounts}
      categories={[...EXPENSE_CATEGORIES]}
      month={ym(y, m)}
      monthLabel={start.toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" })}
      prevMonth={ym(m === 0 ? y - 1 : y, m === 0 ? 11 : m - 1)}
      nextMonth={atCurrent ? null : ym(m === 11 ? y + 1 : y, m === 11 ? 0 : m + 1)}
      canWrite={canEdit(session, "expenses")}
      canDelete={canEdit(session, "expenses") && session.canDelete}
    />
    {canEdit(session, "expenses") && <PastRecordsLink what="spending" />}
    </>
  );
}
