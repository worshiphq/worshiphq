import { redirect } from "next/navigation";
import { requireSession } from "@/lib/auth";
import { canEdit, hasSection } from "@/lib/permissions";
import { db } from "@/lib/db";
import { PageHeader } from "@/components/app/page-header";
import { PastRecordsClient } from "@/components/app/past-records-client";
import { getAccountOptions } from "@/lib/data/accounts";
import { EXPENSE_CATEGORIES } from "@/lib/assets/categories";
import { churchToday, loadServiceGrid } from "@/lib/past-records/store";

export const metadata = { title: "Past records" };

export default async function PastRecordsPage() {
  const session = await requireSession();
  const giving = hasSection(session, "giving");
  const locked = session.planLocked ?? [];
  const spending = hasSection(session, "expenses") && (session.isDemo || session.impersonating || !(locked.includes("expenses") && locked.includes("expenses-lite")));
  if (!giving && !spending) redirect("/app");

  const { today } = await churchToday(session.churchId);
  const [funds, slots, accounts, used, first] = await Promise.all([
    db.fund.findMany({ where: { churchId: session.churchId }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
    db.serviceSlot.findMany({ where: { churchId: session.churchId, active: true }, orderBy: [{ weekday: "asc" }, { startMinute: "asc" }], select: { name: true, weekday: true } }),
    getAccountOptions(session.churchId),
    spending ? db.expense.findMany({ where: { churchId: session.churchId }, select: { category: true }, distinct: ["category"], take: 60 }) : Promise.resolve([]),
    giving ? loadServiceGrid(session.churchId, today.slice(0, 7), "") : Promise.resolve({ cells: {}, already: {} }),
  ]);
  // One entry per category whatever its capitals ("general" and "General" are the same column).
  const categories = [...new Map([...used.map((u) => u.category), ...EXPENSE_CATEGORIES].map((c) => [c.trim().toLowerCase(), c.trim()])).values()].filter(Boolean);

  return (
    <div>
      <PageHeader title="Past records" description="Bring in the giving and spending you kept in books or Excel before WorshipHQ. Nobody is texted, and your account balances stay as they are unless you choose otherwise." />
      <PastRecordsClient
        today={today} funds={funds} services={slots} accounts={accounts.map((a) => ({ id: a.id, name: a.name }))} categories={categories} first={first}
        giving={giving} spending={spending} canGive={canEdit(session, "giving")} canSpend={spending && canEdit(session, "expenses")}
      />
    </div>
  );
}
