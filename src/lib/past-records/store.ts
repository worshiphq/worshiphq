// Past records: reading and saving the grid. Takes the signed-in person's church from the caller, never from the browser.
import "server-only";
import type { GiftMethod, Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { churchTzFor } from "@/lib/data/service-income";
import { ymdInTz, zonedToUtc } from "@/lib/time/tz";
import { collectionDonorName } from "@/lib/giving/collection";
import { PAST_MAX_CELLS, PAST_MIN_YEAR, expenseKeyOf, isYm, isYmd, memberKeyOf, monthEndYmd, monthKeyOf, parseAmount, serviceKeyOf, serviceSlug } from "./shared";

export interface CellIn { row: string; col: string; amount: number | null }
/** "history": old money that today's balances already include. "account": also add it to the balance of that account. */
export interface SaveMode { balance: "history" | "account"; accountId?: string | null; method?: string | null }
export interface GridData { cells: Record<string, number>; already: Record<string, number> }
export type SaveResult = { ok: true; saved: number; removed: number; total: number } | { ok: false; error: string };

export const cellId = (row: string, col: string) => `${row}|${col}`;
const METHODS: GiftMethod[] = ["Cash", "MTN_MoMo", "Bank"];
const r2 = (n: number) => Math.round(n * 100) / 100;

export async function churchToday(churchId: string) {
  const tz = await churchTzFor(churchId);
  return { tz, today: ymdInTz(new Date(), tz) };
}

const nextYm = (ym: string) => { const [y, m] = ym.split("-").map(Number); return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`; };
const monthRange = (fromYm: string, toYm: string, tz: string) => ({ gte: zonedToUtc(`${fromYm}-01`, "00:00", tz), lt: zonedToUtc(`${nextYm(toYm)}-01`, "00:00", tz) });

/** One month of services: the boxes entered here, and what Giving already holds for each day. */
export async function loadServiceGrid(churchId: string, ym: string, service: string): Promise<GridData> {
  if (!isYm(ym)) return { cells: {}, already: {} };
  const { tz } = await churchToday(churchId);
  const gifts = await db.gift.findMany({ where: { churchId, date: monthRange(ym, ym, tz) }, select: { amount: true, date: true, reference: true, fundId: true } });
  const slug = serviceSlug(service);
  const cells: Record<string, number> = {}, already: Record<string, number> = {};
  for (const g of gifts) {
    const ymd = ymdInTz(g.date, tz);
    if (g.fundId && g.reference === `past:svc:${ymd}:${slug}:${g.fundId}`) cells[cellId(ymd, g.fundId)] = Number(g.amount);
    else already[ymd] = r2((already[ymd] ?? 0) + Number(g.amount));
  }
  return { cells, already };
}

/** One year of monthly totals. */
export async function loadMonthGrid(churchId: string, year: number): Promise<GridData> {
  const { tz } = await churchToday(churchId);
  const gifts = await db.gift.findMany({ where: { churchId, date: monthRange(`${year}-01`, `${year}-12`, tz) }, select: { amount: true, date: true, reference: true, fundId: true } });
  const cells: Record<string, number> = {}, already: Record<string, number> = {};
  for (const g of gifts) {
    const ym = ymdInTz(g.date, tz).slice(0, 7);
    if (g.fundId && g.reference === monthKeyOf(ym, g.fundId)) cells[cellId(ym, g.fundId)] = Number(g.amount);
    else already[ym] = r2((already[ym] ?? 0) + Number(g.amount));
  }
  return { cells, already };
}

/** One year of one fund for these members (rows are members, columns are months). */
export async function loadMemberGrid(churchId: string, year: number, fundId: string, personIds: string[]): Promise<GridData> {
  if (!personIds.length) return { cells: {}, already: {} };
  const { tz } = await churchToday(churchId);
  const gifts = await db.gift.findMany({
    where: { churchId, fundId, personId: { in: personIds.slice(0, 100) }, date: monthRange(`${year}-01`, `${year}-12`, tz) },
    select: { amount: true, date: true, reference: true, personId: true },
  });
  const cells: Record<string, number> = {}, already: Record<string, number> = {};
  for (const g of gifts) {
    const ym = ymdInTz(g.date, tz).slice(0, 7), p = g.personId!;
    if (g.reference === memberKeyOf(ym, fundId, p)) cells[cellId(p, ym)] = Number(g.amount);
    else already[p] = r2((already[p] ?? 0) + Number(g.amount));
  }
  return { cells, already };
}

/** One year of spending by category (rows are months). */
export async function loadExpenseGrid(churchId: string, year: number): Promise<GridData> {
  const { tz } = await churchToday(churchId);
  const rows = await db.expense.findMany({ where: { churchId, date: monthRange(`${year}-01`, `${year}-12`, tz) }, select: { amount: true, date: true, source: true, sourceId: true } });
  const cells: Record<string, number> = {}, already: Record<string, number> = {};
  for (const e of rows) {
    const ym = ymdInTz(e.date, tz).slice(0, 7);
    const head = `past:${ym}:`;
    if (e.source === "past" && e.sourceId?.startsWith(head)) cells[cellId(ym, e.sourceId.slice(head.length))] = Number(e.amount);
    else already[ym] = r2((already[ym] ?? 0) + Number(e.amount));
  }
  return { cells, already };
}

function cleanCells(cells: unknown): CellIn[] | string {
  if (!Array.isArray(cells) || cells.length === 0) return "Nothing to save yet.";
  if (cells.length > PAST_MAX_CELLS) return "That is too many boxes for one save. Save a smaller part first.";
  const out = new Map<string, CellIn>();
  for (const c of cells as CellIn[]) {
    const amount = parseAmount(c?.amount);
    if (amount === undefined || typeof c?.row !== "string" || typeof c?.col !== "string" || !c.row || !c.col) return "One of the amounts is not a number. Check the boxes marked in red.";
    out.set(cellId(c.row, c.col), { row: c.row, col: c.col, amount });
  }
  return [...out.values()];
}

const inRange = (ym: string, today: string) => Number(ym.slice(0, 4)) >= PAST_MIN_YEAR && ym <= today.slice(0, 7);

/** The account and balance flag every NEW record of this save gets. Records already there keep theirs. */
async function placement(churchId: string, mode: SaveMode): Promise<{ accountId: string | null; offBalance: boolean } | null> {
  if (mode?.balance !== "account") return { accountId: null, offBalance: true };
  const acc = mode.accountId ? await db.churchAccount.findFirst({ where: { id: mode.accountId, churchId }, select: { id: true } }) : null;
  return acc ? { accountId: acc.id, offBalance: false } : null;
}

type Wanted = { key: string; amount: number | null; data: { fundId: string; donorName: string; personId?: string; date: Date } };

/**
 * Write the boxes: new ones are created, changed ones updated, emptied ones removed. The unique (church, reference) index
 * means two people saving the same box end with one record. `onRemove` keeps a copy in the recycle bin first.
 */
async function writeGifts(churchId: string, branchId: string | null, wanted: Wanted[], mode: SaveMode, canDelete: boolean, onRemove: (id: string) => Promise<unknown>): Promise<SaveResult> {
  const place = await placement(churchId, mode);
  if (!place) return { ok: false, error: "Choose which account this money went into." };
  const method = METHODS.find((m) => m === mode.method) ?? "Cash";
  const have = new Map((await db.gift.findMany({ where: { churchId, reference: { in: wanted.map((w) => w.key) } }, select: { id: true, reference: true, amount: true } })).map((g) => [g.reference!, g]));
  const remove = wanted.filter((w) => w.amount === null && have.has(w.key)).map((w) => have.get(w.key)!.id);
  if (remove.length && !canDelete) return { ok: false, error: "Your role cannot remove records. Put the amount back, or ask the Main Admin to clear it." };
  const put = wanted.filter((w): w is Wanted & { amount: number } => w.amount !== null);
  const changed = put.filter((w) => !have.has(w.key) || Number(have.get(w.key)!.amount) !== w.amount);

  for (const id of remove) await onRemove(id);
  const now = new Date();
  await db.$transaction(async (tx) => {
    const fresh = changed.filter((w) => !have.has(w.key));
    if (fresh.length) {
      const made = await tx.gift.createMany({
        skipDuplicates: true, // someone else saved the same box a moment ago: that record is updated just below
        data: fresh.map((w): Prisma.GiftCreateManyInput => ({
          churchId, branchId, reference: w.key, amount: w.amount, method, currency: "GHS", ...w.data, ...place, pendingDeposit: false, receiptSent: false,
          thanksSentAt: now, // an old gift never sets off a thank-you text
        })),
      });
      if (made.count < fresh.length) for (const w of fresh) await tx.gift.updateMany({ where: { churchId, reference: w.key }, data: { amount: w.amount } });
    }
    for (const w of changed) {
      if (have.has(w.key)) await tx.gift.updateMany({ where: { churchId, reference: w.key }, data: { amount: w.amount } });
    }
    if (remove.length) await tx.gift.deleteMany({ where: { churchId, id: { in: remove } } });
  }, { timeout: 45_000, maxWait: 15_000 });
  return { ok: true, saved: changed.length, removed: remove.length, total: r2(changed.reduce((s, w) => s + w.amount, 0)) };
}

async function fundsById(churchId: string, ids: string[]) {
  return new Map((await db.fund.findMany({ where: { churchId, id: { in: [...new Set(ids)] } }, select: { id: true, name: true } })).map((f) => [f.id, f.name]));
}

export interface Writer { churchId: string; branchId: string | null; canDelete: boolean; name: string; userId: string; onRemoveGift: (id: string) => Promise<unknown>; onRemoveExpense: (id: string) => Promise<unknown> }

/** Offertory, tithes and so on: one total per service day, or one per month. Rows are dates (or months), columns are funds. */
export async function saveTotals(w: Writer, input: { kind: "service" | "month"; service?: string | null; cells: CellIn[] } & SaveMode): Promise<SaveResult> {
  const cells = cleanCells(input.cells);
  if (typeof cells === "string") return { ok: false, error: cells };
  const { tz, today } = await churchToday(w.churchId);
  const funds = await fundsById(w.churchId, cells.map((c) => c.col));
  const service = (input.service ?? "").trim().slice(0, 60);
  const wanted: Wanted[] = [];
  for (const c of cells) {
    const fund = funds.get(c.col);
    if (!fund) return { ok: false, error: "One of the funds was not found. Reload the page and try again." };
    const monthly = input.kind === "month";
    if (monthly ? !isYm(c.row) || !inRange(c.row, today) : !isYmd(c.row) || c.row > today || !inRange(c.row.slice(0, 7), today)) return { ok: false, error: "Past records cannot be dated in the future." };
    const ymd = monthly ? monthEndYmd(c.row, today) : c.row;
    wanted.push({
      key: monthly ? monthKeyOf(c.row, c.col) : serviceKeyOf(c.row, service, c.col), amount: c.amount,
      data: { fundId: c.col, donorName: collectionDonorName(fund, monthly ? "whole month" : service), date: zonedToUtc(ymd, "12:00", tz) },
    });
  }
  return writeGifts(w.churchId, w.branchId, wanted, input, w.canDelete, w.onRemoveGift);
}

/** What each member gave each month. Rows are members, columns are months. */
export async function saveMembers(w: Writer, input: { fundId: string; cells: CellIn[] } & SaveMode): Promise<SaveResult> {
  const cells = cleanCells(input.cells);
  if (typeof cells === "string") return { ok: false, error: cells };
  const { tz, today } = await churchToday(w.churchId);
  const funds = await fundsById(w.churchId, [String(input.fundId ?? "")]);
  if (!funds.size) return { ok: false, error: "Choose which fund this is for." };
  const people = new Map((await db.person.findMany({ where: { churchId: w.churchId, id: { in: [...new Set(cells.map((c) => c.row))] } }, select: { id: true, firstName: true, lastName: true } })).map((p) => [p.id, `${p.firstName} ${p.lastName}`]));
  const wanted: Wanted[] = [];
  for (const c of cells) {
    const name = people.get(c.row);
    if (!name) return { ok: false, error: "One of the members was not found. Reload the page and try again." };
    if (!isYm(c.col) || !inRange(c.col, today)) return { ok: false, error: "Past records cannot be dated in the future." };
    wanted.push({ key: memberKeyOf(c.col, input.fundId, c.row), amount: c.amount, data: { fundId: input.fundId, personId: c.row, donorName: name, date: zonedToUtc(monthEndYmd(c.col, today), "12:00", tz) } });
  }
  return writeGifts(w.churchId, w.branchId, wanted, input, w.canDelete, w.onRemoveGift);
}

/** What was spent each month, by category. Rows are months, columns are categories. */
export async function saveExpenses(w: Writer, input: { cells: CellIn[] } & SaveMode): Promise<SaveResult> {
  const cells = cleanCells(input.cells);
  if (typeof cells === "string") return { ok: false, error: cells };
  const { tz, today } = await churchToday(w.churchId);
  const place = await placement(w.churchId, input);
  if (!place) return { ok: false, error: "Choose which account this money came out of." };
  if (cells.some((c) => !isYm(c.row) || !inRange(c.row, today))) return { ok: false, error: "Past records cannot be dated in the future." };
  const wanted = cells.map((c) => ({ ...c, col: c.col.trim().slice(0, 60), key: expenseKeyOf(c.row, c.col.slice(0, 60)) }));
  const keys = wanted.map((c) => c.key);

  const before = await db.expense.findMany({ where: { churchId: w.churchId, source: "past", sourceId: { in: keys } }, select: { id: true, sourceId: true } });
  const emptied = new Set(wanted.filter((c) => c.amount === null).map((c) => c.key));
  const remove = before.filter((e) => emptied.has(e.sourceId!)).map((e) => e.id);
  if (remove.length && !w.canDelete) return { ok: false, error: "Your role cannot remove records. Put the amount back, or ask the Main Admin to clear it." };
  for (const id of remove) await w.onRemoveExpense(id);

  let saved = 0, total = 0;
  await db.$transaction(async (tx) => {
    // Expenses have no unique key, so saves for one church take turns and each looks again once it is its turn.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`past-expenses:${w.churchId}`}))`;
    const have = new Map((await tx.expense.findMany({ where: { churchId: w.churchId, source: "past", sourceId: { in: keys } }, select: { id: true, sourceId: true, amount: true } })).map((e) => [e.sourceId!, e]));
    const fresh: Prisma.ExpenseCreateManyInput[] = [];
    for (const c of wanted) {
      if (c.amount === null) continue;
      const e = have.get(c.key);
      if (e && Number(e.amount) === c.amount) continue;
      saved++; total += c.amount;
      if (e) await tx.expense.update({ where: { id: e.id }, data: { amount: c.amount } });
      else fresh.push({
        churchId: w.churchId, description: `${c.col} (whole month)`, category: c.col, amount: c.amount, date: zonedToUtc(monthEndYmd(c.row, today), "12:00", tz),
        source: "past", sourceId: c.key, createdById: w.userId, createdByName: w.name, ...place,
      });
    }
    if (fresh.length) await tx.expense.createMany({ data: fresh });
    if (remove.length) await tx.expense.deleteMany({ where: { churchId: w.churchId, id: { in: remove } } });
  }, { timeout: 45_000, maxWait: 15_000 });
  return { ok: true, saved, removed: remove.length, total: r2(total) };
}

