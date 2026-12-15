"use server";

// Past records: a church joining today enters the giving and spending it kept in books or Excel before.
// See src/lib/past-records/store.ts for how a box becomes one record, and why balances are not touched by default.

import { revalidatePath } from "next/cache";
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { requireSession, assertCanWrite, PlanLockedError } from "@/lib/auth";
import { canEdit, hasSection, type Session } from "@/lib/permissions";
import { logAudit } from "@/lib/audit";
import { RecycleBin } from "@/lib/recycle-bin";
import { personSearchAnd } from "@/lib/data/person-search";
import { PAST_MIN_YEAR } from "@/lib/past-records/shared";
import { loadExpenseGrid, loadMemberGrid, loadMonthGrid, loadServiceGrid, saveExpenses, saveMembers, saveTotals, type CellIn, type GridData, type SaveMode, type SaveResult, type Writer } from "@/lib/past-records/store";

const PAGE = 25;
const EMPTY: GridData = { cells: {}, already: {} };
const yearOf = (v: unknown) => { const n = Math.floor(Number(v)); return Number.isFinite(n) && n >= PAST_MIN_YEAR && n <= new Date().getFullYear() + 1 ? n : new Date().getFullYear(); };
const fail = (e: unknown): SaveResult => ({ ok: false, error: e instanceof Error ? e.message : "Something went wrong. Please try again." });

function writerFor(session: Session): Writer {
  return {
    churchId: session.churchId, branchId: session.branchId ?? null, canDelete: session.canDelete, name: session.name, userId: session.userId,
    onRemoveGift: (id) => RecycleBin.captureGift(session, id), onRemoveExpense: (id) => RecycleBin.captureExpense(session, id),
  };
}

/** Spending needs the Expenses section and a plan with Expenses or Money out. */
function assertSpending(session: Session) {
  const locked = session.planLocked ?? [];
  if (!session.isDemo && !session.impersonating && locked.includes("expenses") && locked.includes("expenses-lite")) throw new PlanLockedError("expenses-lite");
}

async function finish(session: Session, what: string, r: SaveResult): Promise<SaveResult> {
  if (r.ok && (r.saved || r.removed)) {
    await logAudit({ churchId: session.churchId, userId: session.userId, action: "update", entity: "past-records", detail: `Past records: ${what}. ${r.saved} saved (GHS ${r.total})${r.removed ? `, ${r.removed} cleared` : ""}` });
    for (const p of ["/app", "/app/giving", "/app/accounting", "/app/expenses", "/app/money-out", "/app/reports"]) revalidatePath(p);
  }
  return r;
}

export async function loadPastServices(ym: string, service: string): Promise<GridData> {
  const s = await requireSession();
  return hasSection(s, "giving") ? loadServiceGrid(s.churchId, String(ym), String(service ?? "")) : EMPTY;
}

export async function loadPastMonths(year: number): Promise<GridData> {
  const s = await requireSession();
  return hasSection(s, "giving") ? loadMonthGrid(s.churchId, yearOf(year)) : EMPTY;
}

export async function loadPastExpenses(year: number): Promise<GridData> {
  const s = await requireSession();
  return hasSection(s, "expenses") ? loadExpenseGrid(s.churchId, yearOf(year)) : EMPTY;
}

export async function loadPastMembers(input: { year: number; fundId: string; search: string; page: number }): Promise<GridData & { people: { id: string; name: string; memberId: string | null }[]; total: number; page: number; pages: number }> {
  const s = await requireSession();
  if (!hasSection(s, "giving")) return { ...EMPTY, people: [], total: 0, page: 1, pages: 1 };
  const where: Prisma.PersonWhereInput = { churchId: s.churchId, status: { not: "visitor" }, AND: await personSearchAnd(s.churchId, String(input.search ?? "")) };
  const total = await db.person.count({ where });
  const pages = Math.max(1, Math.ceil(total / PAGE));
  const page = Math.min(Math.max(1, Math.floor(Number(input.page) || 1)), pages);
  const rows = await db.person.findMany({ where, orderBy: [{ firstName: "asc" }, { lastName: "asc" }, { id: "asc" }], skip: (page - 1) * PAGE, take: PAGE, select: { id: true, firstName: true, lastName: true, memberId: true } });
  const grid = await loadMemberGrid(s.churchId, yearOf(input.year), String(input.fundId ?? ""), rows.map((p) => p.id));
  return { ...grid, people: rows.map((p) => ({ id: p.id, name: `${p.firstName} ${p.lastName}`, memberId: p.memberId })), total, page, pages };
}

export async function savePastTotals(input: { kind: "service" | "month"; service?: string | null; cells: CellIn[] } & SaveMode): Promise<SaveResult> {
  try {
    const s = await requireSession();
    assertCanWrite(s, "giving");
    return await finish(s, input.kind === "month" ? "monthly giving totals" : "giving by service", await saveTotals(writerFor(s), input));
  } catch (e) { return fail(e); }
}

export async function savePastMembers(input: { fundId: string; cells: CellIn[] } & SaveMode): Promise<SaveResult> {
  try {
    const s = await requireSession();
    assertCanWrite(s, "giving");
    return await finish(s, "members' giving", await saveMembers(writerFor(s), input));
  } catch (e) { return fail(e); }
}

export async function savePastExpenses(input: { cells: CellIn[] } & SaveMode): Promise<SaveResult> {
  try {
    const s = await requireSession();
    if (!hasSection(s, "expenses")) throw new Error("Your role cannot record money going out.");
    assertSpending(s);
    // Not assertCanWrite(s, "expenses"): that asks for the Pro Expenses page, and Starter churches have Money out instead.
    assertCanWrite(s);
    if (!canEdit(s, "expenses")) throw new Error("Your role can view this but not make changes to it.");
    return await finish(s, "monthly spending", await saveExpenses(writerFor(s), input));
  } catch (e) { return fail(e); }
}

/** A new column: finds the fund by name (any capitals), or makes it. */
export async function addPastFund(name: string): Promise<{ ok: true; fund: { id: string; name: string } } | { ok: false; error: string }> {
  try {
    const s = await requireSession();
    assertCanWrite(s, "giving");
    const clean = String(name ?? "").trim().replace(/\s+/g, " ").slice(0, 60);
    if (!clean) return { ok: false, error: "Type a name first." };
    const fund = (await db.fund.findFirst({ where: { churchId: s.churchId, name: { equals: clean, mode: "insensitive" } }, select: { id: true, name: true } }))
      ?? (await db.fund.create({ data: { churchId: s.churchId, name: clean }, select: { id: true, name: true } }));
    return { ok: true, fund };
  } catch (e) { return { ok: false, error: e instanceof Error ? e.message : "Something went wrong." }; }
}
