import { Plus, Download } from "lucide-react";
import { canEdit } from "@/lib/permissions";
import { PageHeader } from "@/components/app/page-header";
import { Button } from "@/components/ui/button";
import { requireModule } from "@/lib/auth";
import { createTransaction } from "@/app/actions/accounting";
import { ActionDialog, Field } from "@/components/app/action-dialog";
import { AccountingClient } from "@/components/app/accounting/accounting-client";
import { getAccountsWithBalances } from "@/lib/data/accounts";
import { getLedger, parseLedgerParams } from "@/lib/data/ledger";
import { ledgerQuery } from "@/lib/ledger-query";
import { db } from "@/lib/db";

export const metadata = { title: "Accounting" };

export default async function AccountingPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await requireModule("accounting");
  const params = await searchParams;
  const { period, filters } = parseLedgerParams(params);

  const [ledger, accounts, funds, unTx, unGift, unExp, nbTx, nbGift] = await Promise.all([
    getLedger(session.churchId, period, filters),
    getAccountsWithBalances(session.churchId),
    db.fund.findMany({
      where: { churchId: session.churchId },
      orderBy: { name: "asc" },
      select: { id: true, name: true, color: true, restricted: true, gifts: { where: { offBalance: false }, select: { amount: true } }, expenses: { where: { offBalance: false }, select: { amount: true } } },
    }),
    db.transaction.aggregate({ where: { churchId: session.churchId, accountId: null, pendingDeposit: false }, _sum: { amount: true }, _count: true }),
    db.gift.aggregate({ where: { churchId: session.churchId, accountId: null, pendingDeposit: false, offBalance: false }, _sum: { amount: true }, _count: true }),
    db.expense.aggregate({ where: { churchId: session.churchId, accountId: null, offBalance: false }, _sum: { amount: true }, _count: true }),
    // Money received but not put into an account yet (e.g. cash still in hand).
    db.transaction.aggregate({ where: { churchId: session.churchId, pendingDeposit: true }, _sum: { amount: true }, _count: true }),
    db.gift.aggregate({ where: { churchId: session.churchId, pendingDeposit: true }, _sum: { amount: true }, _count: true }),
  ]);
  const notBanked = {
    count: nbTx._count + nbGift._count,
    total: Number(nbTx._sum.amount ?? 0) + Number(nbGift._sum.amount ?? 0),
  };
  // All-time money with no account attached (folded into the default account).
  const unassigned = {
    count: unTx._count + unGift._count + unExp._count,
    net: Number(unTx._sum.amount ?? 0) + Number(unGift._sum.amount ?? 0) - Number(unExp._sum.amount ?? 0),
    defaultAccount: accounts.find((a) => a.isDefault)?.name ?? accounts[0]?.name ?? "the default account",
  };
  const fundRows = funds.map((f) => ({
    id: f.id,
    name: f.name,
    color: f.color,
    giftCount: f.gifts.length,
    total: f.gifts.reduce((s, g) => s + Number(g.amount), 0),
    restricted: f.restricted,
    spent: f.expenses.reduce((s, e) => s + e.amount, 0),
  }));
  const accountOptions = [
    { label: "- No account -", value: "" },
    ...accounts.map((a) => ({ label: a.isDefault ? `${a.name} (default)` : a.name, value: a.id })),
  ];
  const exportQs = ledgerQuery(ledger.period, { ...ledger.filters, page: 1 }).toString();

  return (
    <div>
      <PageHeader title="Accounting" description="Every cedi in and out of your church: giving, expenses and other entries, across your bank, Mobile Money and cash accounts.">
        <a href={`/api/export/transactions?${exportQs}`}><Button variant="secondary" size="sm"><Download /> Export Excel</Button></a>
        <ActionDialog
          triggerLabel="New transaction"
          triggerIcon={<Plus />}
          title="Record transaction"
          description="Log income or an expense that isn't recorded in Giving or Expenses."
          submitLabel="Save transaction"
          action={createTransaction}
          disabled={!canEdit(session, "accounting")}
        >
          <Field label="Description" name="description" placeholder="e.g. Hall rental, bank interest" required />
          <div className="grid grid-cols-2 gap-3">
            <Field label="Type" name="type" options={["Income", "Expense"]} />
            <Field label="Amount (₵)" name="amount" type="number" inputMode="decimal" step="0.01" placeholder="0.00" required />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Date" name="date" type="date" defaultValue={new Date().toISOString().slice(0, 10)} />
            {accounts.length > 0 && <Field label="Account" name="accountId" type="select" options={accountOptions} hint="Which account the money moves through" />}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Category" name="category" placeholder="Rent / Operations" defaultValue="General" hint="The type of income or expense" />
            <Field label="Fund" name="fund" placeholder="General" defaultValue="General" hint="Which pot of money" />
          </div>
        </ActionDialog>
      </PageHeader>

      <AccountingClient
        ledger={ledger}
        accounts={accounts}
        funds={fundRows}
        unassigned={unassigned}
        notBanked={notBanked}
        canWrite={canEdit(session, "accounting")}
        canDelete={session.canDelete && canEdit(session, "accounting")}
        fundAccounting={session.isDemo || !session.planLocked?.includes("fund-accounting")}
      />
    </div>
  );
}
