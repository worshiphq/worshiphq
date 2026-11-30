import "server-only";
import { db } from "@/lib/db";

/**
 * Dues: welfare is the built-in one ("welfare"); a Max church can add more (Building levy, Youth dues...), each with
 * its own monthly rate, payments, money out and balance. They share the welfare tables, told apart by `duesId`.
 */
export const WELFARE = "welfare";

export type Dues = {
  id: string;
  name: string;
  isWelfare: boolean;
  /** Church-wide start for non-welfare dues (welfare keeps its own on the church). */
  startDate: Date | null;
  receiptTemplate: string | null;
  reminderTemplate: string | null;
  /** Ledger category and fund the money is posted under. */
  category: string;
  fund: string;
};

export const WELFARE_DUES: Dues = { id: WELFARE, name: "Welfare", isWelfare: true, startDate: null, receiptTemplate: null, reminderTemplate: null, category: "Welfare Dues", fund: "Welfare" };

/** The church's extra dues (not archived), oldest first. */
export async function listChurchDues(churchId: string) {
  return db.churchDues.findMany({ where: { churchId, archivedAt: null }, orderBy: { createdAt: "asc" }, select: { id: true, name: true } });
}

/**
 * The dues a request is about. Welfare always; another one only if it belongs to this church, is not archived, and
 * the church's plan includes extra dues. Null otherwise.
 */
export async function resolveDues(churchId: string, duesId: string | null | undefined): Promise<Dues | null> {
  const id = (duesId ?? "").trim() || WELFARE;
  if (id === WELFARE) return WELFARE_DUES;
  const [row, { churchHasFeature }] = await Promise.all([
    db.churchDues.findFirst({ where: { id, churchId, archivedAt: null } }),
    import("@/lib/plan-gate-server"),
  ]);
  if (!row || !(await churchHasFeature(churchId, "custom-dues"))) return null;
  return {
    id: row.id, name: row.name, isWelfare: false, startDate: row.startDate,
    receiptTemplate: row.receiptTemplate, reminderTemplate: row.reminderTemplate,
    category: row.name, fund: row.name,
  };
}

/** Default SMS wording, with the dues' own name. */
export function defaultDuesReceipt(d: Dues) {
  return `Dear {title} {name}, your ${d.isWelfare ? "welfare dues" : d.name} of GHS {amount} for {months} have been received by {church}. {balance} God bless.`;
}
export function defaultDuesReminder(d: Dues) {
  return `Dear {title} {name}, a friendly reminder from {church}: your ${d.isWelfare ? "welfare dues" : d.name} balance is GHS {owed}. Kindly settle when you can. God bless you.`;
}
