"use server";

import { revalidatePath } from "next/cache";
import { requireSession, assertCanWrite, assertCanDelete, PlanLockedError } from "@/lib/auth";
import { hasSection, type Session } from "@/lib/permissions";
import { db } from "@/lib/db";
import { logAudit } from "@/lib/audit";
import { RecycleBin } from "@/lib/recycle-bin";
import { ctxFrom, postExpense, updateExpenseCore, lockedExpenseReason, type ExpenseInput } from "@/lib/expenses/post";
import { str, strOrNull, num, dateOf, errorText } from "@/lib/form-read";
import { readPhoto } from "@/lib/uploads/photo-field";

/**
 * "Money out" - the Starter-sized expense log. It writes the very same Expense rows as full Expenses (via
 * postExpense, the single source of truth), just with a simpler form and no vendors, approvals, budgets or
 * funds. That means a church's records carry straight over the day they upgrade to Pro, with nothing to migrate.
 *
 * Gating differs from the full Expenses actions: those need the Pro "expenses" feature; these need the Starter
 * "expenses-lite" feature (and also work for a church that happens to have full Expenses, harmlessly).
 */

export type ActionResult = { ok: boolean; error?: string; id?: string };

/** Allowed when the church has the lite log OR full Expenses; refused only when it has neither. */
function assertSpendingAccess(session: Session) {
  if (session.isDemo || session.impersonating) return;
  const locked = session.planLocked ?? [];
  if (locked.includes("expenses-lite") && locked.includes("expenses")) throw new PlanLockedError("expenses-lite");
}

async function writer(): Promise<Session> {
  const session = await requireSession();
  if (!hasSection(session, "expenses")) throw new Error("Your role cannot record money going out.");
  assertCanWrite(session, "expenses");
  assertSpendingAccess(session);
  return session;
}

function moneyFields(fd: FormData, receiptUrl: string | null | undefined): ExpenseInput {
  return {
    description: str(fd, "description"),
    amount: num(fd, "amount") ?? 0,
    category: str(fd, "category"),
    date: dateOf(fd, "date"),
    paymentMethod: strOrNull(fd, "paymentMethod"),
    accountId: strOrNull(fd, "accountId"),
    notes: strOrNull(fd, "notes"),
    ...(receiptUrl !== undefined ? { receiptUrl } : {}),
  };
}

export async function createMoneyOut(fd: FormData): Promise<ActionResult> {
  try {
    const session = await writer();
    const receipt = await readPhoto(fd, "receipt", "receipts");
    if (!receipt.ok) return receipt;
    const res = await postExpense(ctxFrom(session), moneyFields(fd, receipt.value ?? null));
    if (res.ok) revalidatePath("/app/money-out");
    return res.ok ? { ok: true, id: res.id } : { ok: false, error: res.error };
  } catch (e) {
    return { ok: false, error: errorText(e) };
  }
}

export async function updateMoneyOut(fd: FormData): Promise<ActionResult> {
  try {
    const session = await writer();
    const receipt = await readPhoto(fd, "receipt", "receipts");
    if (!receipt.ok) return receipt;
    const id = str(fd, "id");
    const res = await updateExpenseCore(ctxFrom(session), id, moneyFields(fd, receipt.value));
    if (res.ok) revalidatePath("/app/money-out");
    return res.ok ? { ok: true, id } : { ok: false, error: res.error };
  } catch (e) {
    return { ok: false, error: errorText(e) };
  }
}

export async function deleteMoneyOut(fd: FormData): Promise<ActionResult> {
  try {
    const session = await writer();
    assertCanDelete(session);
    const id = str(fd, "id");
    const expense = await db.expense.findFirst({ where: { id, churchId: session.churchId }, select: { description: true, amount: true } });
    if (!expense) return { ok: false, error: "That record was not found." };
    const locked = await lockedExpenseReason(session.churchId, id);
    if (locked) return { ok: false, error: locked };

    await RecycleBin.captureExpense(session, id);
    await db.expense.deleteMany({ where: { id, churchId: session.churchId } });
    await logAudit({ churchId: session.churchId, userId: session.userId, action: "delete", entity: "expense", entityId: id, detail: `Deleted GHS ${expense.amount} money out: ${expense.description}` });
    revalidatePath("/app/money-out");
    revalidatePath("/app/expenses");
    return { ok: true };
  } catch (e) {
    return { ok: false, error: errorText(e) };
  }
}
