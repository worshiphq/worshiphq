import "server-only";
import { db } from "@/lib/db";

export interface AccountWithBalance {
  id: string;
  name: string;
  type: string;
  bankName: string | null;
  accountNumber: string | null;
  openingBalance: number;
  isDefault: boolean;
  /** opening + signed transactions + gifts banked here − expenses paid from here. */
  balance: number;
  inflow: number;   // gifts + positive transactions
  outflow: number;  // expenses + negative transactions
}

/**
 * Every account with its live balance. A church's money lives in one or more
 * accounts (bank / mobile-money / cash); giving is banked into an account and
 * expenses are paid out of one, so each shows what's actually in it.
 */
export async function getAccountsWithBalances(churchId: string): Promise<AccountWithBalance[]> {
  const [accounts, txns, gifts, expenses] = await Promise.all([
    db.churchAccount.findMany({
      where: { churchId },
      orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }],
    }),
    // Money marked "not banked yet" is real income but sits in no account, so it is left out here.
    db.transaction.groupBy({ by: ["accountId"], where: { churchId, pendingDeposit: false }, _sum: { amount: true } }),
    // Past records (offBalance) are history only: the opening balance already includes them.
    db.gift.groupBy({ by: ["accountId"], where: { churchId, pendingDeposit: false, offBalance: false }, _sum: { amount: true } }),
    db.expense.groupBy({ by: ["accountId"], where: { churchId, offBalance: false }, _sum: { amount: true } }),
  ]);

  // The default account (first by the ordering above) absorbs any money that was
  // recorded without an explicit account - e.g. giving entered before accounts
  // existed, or any path that didn't tag one. This keeps account balances
  // reconciled with the income/expense totals instead of silently dropping it.
  const defaultId = accounts[0]?.id ?? null;
  const key = (accountId: string | null) => accountId ?? defaultId;

  const sumInto = (rows: { accountId: string | null; _sum: { amount: unknown } }[]) => {
    const m = new Map<string | null, number>();
    for (const r of rows) {
      const k = key(r.accountId);
      m.set(k, (m.get(k) ?? 0) + Number(r._sum.amount ?? 0));
    }
    return m;
  };

  const txnMap = sumInto(txns);
  const giftMap = sumInto(gifts);
  const expMap = sumInto(expenses);

  return accounts.map((a) => {
    const txnSum = txnMap.get(a.id) ?? 0;       // signed
    const giftSum = giftMap.get(a.id) ?? 0;     // positive
    const expSum = expMap.get(a.id) ?? 0;       // positive (subtract)
    const inflow = giftSum + Math.max(0, txnSum);
    const outflow = expSum + Math.max(0, -txnSum);
    return {
      id: a.id,
      name: a.name,
      type: a.type,
      bankName: a.bankName,
      accountNumber: a.accountNumber,
      openingBalance: a.openingBalance,
      isDefault: a.isDefault,
      balance: a.openingBalance + txnSum + giftSum - expSum,
      inflow,
      outflow,
    };
  });
}

/** The church's default account id (money lands here unless another is chosen). */
export async function defaultAccountId(churchId: string): Promise<string | null> {
  const acc =
    (await db.churchAccount.findFirst({ where: { churchId, isDefault: true }, select: { id: true } })) ??
    (await db.churchAccount.findFirst({ where: { churchId }, orderBy: { createdAt: "asc" }, select: { id: true } }));
  return acc?.id ?? null;
}

/**
 * The church's default account, creating a "Main Account" the first time any
 * money is recorded if none exists yet. Editable/renamable afterwards.
 */
export async function ensureDefaultAccount(churchId: string): Promise<string> {
  const existing = await defaultAccountId(churchId);
  if (existing) return existing;
  const created = await db.churchAccount.create({
    data: { churchId, name: "Main Account", type: "bank", isDefault: true },
    select: { id: true },
  });
  return created.id;
}

/** Resolve a chosen account for a church, else the default (auto-created). */
export async function resolveAccountId(churchId: string, chosen?: string | null): Promise<string> {
  if (chosen) {
    const own = await db.churchAccount.findFirst({ where: { id: chosen, churchId }, select: { id: true } });
    if (own) return own.id;
  }
  return ensureDefaultAccount(churchId);
}

/**
 * Post a money event into an account as a signed transaction so it shows in the
 * account balance and the unified accounting ledger. `amount` is positive for
 * income, negative for an outflow. Used by dayborn / harvest / pledge payments /
 * welfare, which don't carry an accountId of their own.
 */
export async function postLedgerToAccount(
  churchId: string,
  opts: {
    description: string; category: string; amount: number; accountId?: string | null; fund?: string | null;
    /** Received but not banked yet (cash still in hand): counted as income, but in no account until it is banked. */
    notBanked?: boolean;
  },
): Promise<void> {
  if (!opts.amount || !Number.isFinite(opts.amount)) return;
  // "none" is the account picker's "Not banked yet" choice.
  const notBanked = !!opts.notBanked || opts.accountId === "none";
  const accountId = notBanked ? null : await resolveAccountId(churchId, opts.accountId);
  await db.transaction.create({
    data: {
      churchId,
      accountId,
      pendingDeposit: notBanked,
      description: opts.description,
      category: opts.category,
      fund: opts.fund ?? undefined,
      amount: opts.amount,
    },
  });
}

/**
 * Keep the accounts right when money that was already posted is changed or deleted afterwards (a Day Born week,
 * a harvest contribution, a budget entry, welfare dues). Posts the difference as a clearly labelled correction,
 * so the balance matches again and the history shows what happened. `change` is signed: -50 takes 50 back out.
 * It goes to the church's default account, because the original posting does not record which account it used.
 */
export async function postCorrection(
  churchId: string,
  opts: { what: string; category: string; change: number; fund?: string | null },
): Promise<void> {
  const change = Math.round(opts.change * 100) / 100;
  if (!change) return;
  await postLedgerToAccount(churchId, {
    description: `Correction: ${opts.what} (${change > 0 ? "+" : ""}${change.toLocaleString("en-GB")})`,
    category: opts.category,
    fund: opts.fund ?? null,
    amount: change,
  });
}

/** Lightweight account list for pickers (id, name, isDefault). */
export async function getAccountOptions(churchId: string) {
  return db.churchAccount.findMany({
    where: { churchId },
    orderBy: [{ isDefault: "desc" }, { name: "asc" }],
    select: { id: true, name: true, isDefault: true, type: true },
  });
}

export interface AccountHistoryRow {
  id: string;
  date: string;
  description: string;
  source: "manual" | "giving" | "expense";
  amount: number;        // signed: + income, − expense
  balanceBefore: number;
  balanceAfter: number;
}

export interface AccountHistory {
  account: { id: string; name: string; openingBalance: number };
  current: number;
  rows: AccountHistoryRow[]; // newest first
}

/**
 * A bank-statement style running-balance history for ONE account: every entry
 * (transactions, gifts banked here, expenses paid from here) in date order with
 * the balance before and after it. Starts from the account's opening balance.
 */
export async function getAccountHistory(churchId: string, accountId: string): Promise<AccountHistory | null> {
  const account = await db.churchAccount.findFirst({
    where: { id: accountId, churchId },
    select: { id: true, name: true, openingBalance: true },
  });
  if (!account) return null;

  // The default account (same ordering as getAccountsWithBalance) absorbs any
  // money recorded without an account, so its history must include those too -
  // otherwise its running balance wouldn't match the account's shown balance.
  const accountsOrdered = await db.churchAccount.findMany({
    where: { churchId }, orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }], select: { id: true },
  });
  const isDefault = accountsOrdered[0]?.id === accountId;
  const acctFilter = isDefault ? { OR: [{ accountId }, { accountId: null }] } : { accountId };
  // Not-yet-banked money isn't in any account, so it stays out of the default account's statement too.
  const bankedFilter = isDefault ? { OR: [{ accountId }, { accountId: null, pendingDeposit: false }] } : { accountId };

  const [txns, gifts, expenses] = await Promise.all([
    db.transaction.findMany({ where: { churchId, ...bankedFilter }, select: { id: true, description: true, amount: true, date: true } }),
    db.gift.findMany({ where: { churchId, offBalance: false, ...bankedFilter }, select: { id: true, donorName: true, amount: true, date: true, fund: { select: { name: true } } } }),
    db.expense.findMany({ where: { churchId, offBalance: false, ...acctFilter }, select: { id: true, description: true, amount: true, date: true, vendor: true } }),
  ]);

  type E = { id: string; date: Date; description: string; source: "manual" | "giving" | "expense"; amount: number };
  const entries: E[] = [
    ...txns.map((t) => ({ id: t.id, date: t.date, description: t.description, source: "manual" as const, amount: Number(t.amount) })),
    ...gifts.map((g) => ({ id: g.id, date: g.date, description: `${g.donorName ?? "Anonymous"} - ${g.fund?.name ?? "Gift"}`, source: "giving" as const, amount: Number(g.amount) })),
    ...expenses.map((e) => ({ id: e.id, date: e.date, description: `${e.description}${e.vendor ? ` (${e.vendor})` : ""}`, source: "expense" as const, amount: -Number(e.amount) })),
  ].sort((a, b) => a.date.getTime() - b.date.getTime());

  let bal = account.openingBalance;
  const rows: AccountHistoryRow[] = entries.map((e) => {
    const before = bal;
    bal += e.amount;
    return { id: e.id, date: e.date.toISOString(), description: e.description, source: e.source, amount: e.amount, balanceBefore: before, balanceAfter: bal };
  });
  rows.reverse(); // newest first

  return { account: { id: account.id, name: account.name, openingBalance: account.openingBalance }, current: bal, rows };
}

export interface AccountStatement {
  account: { id: string; name: string; openingBalance: number };
  /** Balance right now. */
  current: number;
  /** Balance at the start of the chosen range, and at its end. */
  startBalance: number;
  endBalance: number;
  totalIn: number;
  totalOut: number;
  rows: AccountHistoryRow[]; // this page, newest first
  page: number;
  pages: number;
  total: number;
}

/**
 * A bank-statement view of one account for a date range: opening balance, every
 * entry with its running balance, closing balance, money in and out. Paginated,
 * so a busy account never turns into an endless scroll.
 */
export async function getAccountStatement(
  churchId: string,
  accountId: string,
  opts: { from?: string | null; to?: string | null; page?: number; pageSize?: number },
): Promise<AccountStatement | null> {
  const history = await getAccountHistory(churchId, accountId);
  if (!history) return null;
  const pageSize = opts.pageSize ?? 30;
  const fromT = opts.from ? new Date(`${opts.from}T00:00:00`).getTime() : -Infinity;
  const toT = opts.to ? new Date(`${opts.to}T23:59:59.999`).getTime() : Infinity;

  const inRange = history.rows.filter((r) => { const t = new Date(r.date).getTime(); return t >= fromT && t <= toT; });
  const before = history.rows.find((r) => new Date(r.date).getTime() < fromT); // newest entry before the range
  const startBalance = before ? before.balanceAfter : history.account.openingBalance;
  const endBalance = inRange.length ? inRange[0].balanceAfter : startBalance;
  const totalIn = inRange.filter((r) => r.amount > 0).reduce((s, r) => s + r.amount, 0);
  const totalOut = inRange.filter((r) => r.amount < 0).reduce((s, r) => s - r.amount, 0);

  const pages = Math.max(1, Math.ceil(inRange.length / pageSize));
  const page = Math.min(Math.max(1, opts.page ?? 1), pages);
  return {
    account: history.account,
    current: history.current,
    startBalance,
    endBalance,
    totalIn,
    totalOut,
    rows: inRange.slice((page - 1) * pageSize, page * pageSize),
    page,
    pages,
    total: inRange.length,
  };
}
