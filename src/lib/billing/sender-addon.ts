import "server-only";
import { db } from "@/lib/db";
import { ttlCached, ttlInvalidate } from "@/lib/ttl-cache";
import { effectivePlan, paidPlan, planRank, type PlanId } from "@/lib/plan-gate";
import { SENDER_ADDON_GHS } from "@/config/sender-id";

/**
 * The church's own SMS sender name (Sender ID) as a paid add-on for Pro.
 *
 *  - Max: included, nothing to pay.
 *  - Pro: only when SuperAdmin approves it for that church. Then GHS 30 a month is added to its plan: charged with the
 *    next plan payment, or paid on its own in Settings, Billing, for the rest of the period it has already paid for.
 *  - Starter: an approval means the church is moving to Pro, so its next payment is Pro plus the add-on. If it renews
 *    Starter instead, the approval is set aside until SuperAdmin approves it again.
 *  - A Pro church whose add-on is not paid keeps its approved name, but its texts go out under WorshipHQ's sender
 *    with its name line until it pays.
 *
 * Kept in SiteContent (`sender-addon:<churchId>`), so no table change was needed.
 */
export type SenderAddon = {
  approved: boolean;
  approvedAt?: string;
  approvedBy?: string;
  /** The add-on is paid up to this moment. */
  paidUntil?: string | null;
  log?: { at: string; what: string }[];
};

const key = (churchId: string) => `sender-addon:${churchId}`;
const DAY = 86_400_000;
const MONTH = 30.44 * DAY;

function parse(value: unknown): SenderAddon {
  const v = value as SenderAddon | null | undefined;
  return v && typeof v === "object" && !Array.isArray(v) ? { ...v, approved: v.approved === true } : { approved: false };
}

export async function getSenderAddon(churchId: string): Promise<SenderAddon> {
  return ttlCached(key(churchId), 60_000, async () => parse((await db.siteContent.findUnique({ where: { key: key(churchId) } }))?.value));
}

/** For the SuperAdmin church list: one query for the whole page. */
export async function getSenderAddons(churchIds: string[]): Promise<Map<string, SenderAddon>> {
  if (!churchIds.length) return new Map();
  const rows = await db.siteContent.findMany({ where: { key: { in: churchIds.map(key) } } });
  return new Map(rows.map((r) => [r.key.slice("sender-addon:".length), parse(r.value)]));
}

async function save(churchId: string, next: SenderAddon, what: string) {
  const log = [...(next.log ?? []), { at: new Date().toISOString(), what }].slice(-20);
  const value = { ...next, log } as object;
  await db.siteContent.upsert({ where: { key: key(churchId) }, update: { value }, create: { key: key(churchId), value } });
  ttlInvalidate(key(churchId));
}

export async function setSenderAddonApproved(churchId: string, approved: boolean, by: string) {
  const cur = await getSenderAddon(churchId);
  await save(churchId, approved ? { ...cur, approved: true, approvedAt: new Date().toISOString(), approvedBy: by } : { ...cur, approved: false }, approved ? `Approved by ${by}` : `Turned off by ${by}`);
}

/** After a payment that carried the add-on. Never shortens what was already paid. */
export async function markSenderAddonPaid(churchId: string, until: Date, what: string) {
  const cur = await getSenderAddon(churchId);
  const prev = cur.paidUntil ? Date.parse(cur.paidUntil) : 0;
  await save(churchId, { ...cur, paidUntil: new Date(Math.max(prev, until.getTime())).toISOString() }, what);
}

/** A Starter renewal sets an approval aside: it only applies again once SuperAdmin approves it again. */
export async function setAsideOnStarterRenewal(churchId: string) {
  const cur = await getSenderAddon(churchId);
  if (cur.approved) await save(churchId, { ...cur, approved: false }, "Set aside: the church renewed Starter instead of moving to Pro");
}

/** Whole months from `from` to `to`, rounded up, at least 1 and at most 12. For showing, not for pricing. */
export function monthsBetween(from: Date, to: Date): number {
  return Math.min(12, Math.max(1, Math.ceil((to.getTime() - from.getTime() - DAY) / MONTH)));
}

/** The add-on for part of a period, by the day: GHS 30 a month, at least GHS 1, never more than a year. */
export function partPeriodGhs(from: Date, to: Date): number {
  const ghs = Math.round((SENDER_ADDON_GHS * (to.getTime() - from.getTime())) / MONTH);
  return Math.min(12 * SENDER_ADDON_GHS, Math.max(1, ghs));
}

/**
 * What the add-on adds to a plan payment. Only a Pro payment carries it (Max includes the name; Starter cannot use it).
 * A full period is 1 month or 12; an upgrade inside a paid period pays for the months left, minus any already paid.
 */
export function senderAddonForPlanPayment(addon: SenderAddon, opts: { plan: string; interval: "monthly" | "yearly"; prorated: boolean; periodEnd: Date | null; now?: Date }): { ghs: number; months: number } {
  if (!addon.approved || opts.plan !== "pro") return { ghs: 0, months: 0 };
  const now = opts.now ?? new Date();
  if (opts.prorated && opts.periodEnd && opts.periodEnd.getTime() > now.getTime()) {
    const paid = addon.paidUntil ? Date.parse(addon.paidUntil) : 0;
    if (paid >= opts.periodEnd.getTime()) return { ghs: 0, months: 0 };
    // An upgrade inside a paid period pays for the days left, so moving to Pro the day before renewal costs about GHS 1.
    const from = new Date(Math.max(now.getTime(), paid));
    return { ghs: partPeriodGhs(from, opts.periodEnd), months: monthsBetween(from, opts.periodEnd) };
  }
  const months = opts.interval === "yearly" ? 12 : 1;
  return { ghs: months * SENDER_ADDON_GHS, months };
}

type Sub = { plan: string; status?: string | null; renewsAt?: Date | null; trialPlan?: string | null; trialEndsAt?: Date | null } | null;

async function subOf(churchId: string): Promise<Sub> {
  return db.subscription.findUnique({ where: { churchId }, select: { plan: true, status: true, renewsAt: true, trialPlan: true, trialEndsAt: true } });
}

/**
 * Where a church stands with its own sender name. `due` is what a Pro church still owes for the period it has already
 * paid for (the add-on was approved after it paid).
 */
export async function senderAddonStatus(churchId: string, now = new Date()): Promise<{
  plan: PlanId;
  addon: SenderAddon;
  /** Can it ask for a name, and do its texts go out under that name once the networks approve it? */
  allowed: boolean;
  reason: "max" | "addon" | "unpaid" | "starter-approved" | "not-approved";
  due: { ghs: number; months: number; until: string } | null;
}> {
  const [sub, addon] = await Promise.all([subOf(churchId), getSenderAddon(churchId)]);
  // A Max trial lets the church use its name, as Max always has. The add-on itself follows the plan the church PAYS for:
  // a Starter church trying Pro is not asked to pay for an add-on its Starter renewal would then set aside.
  if (planRank(effectivePlan(sub, now)) >= planRank("max")) return { plan: "max", addon, allowed: true, reason: "max", due: null };
  const plan = paidPlan(sub, now);
  if (!addon.approved) return { plan, addon, allowed: false, reason: "not-approved", due: null };
  if (plan !== "pro") return { plan, addon, allowed: false, reason: "starter-approved", due: null };
  const paid = addon.paidUntil ? Date.parse(addon.paidUntil) : 0;
  if (paid > now.getTime()) return { plan, addon, allowed: true, reason: "addon", due: null };
  const end = sub?.renewsAt && sub.renewsAt.getTime() > now.getTime() ? sub.renewsAt : null;
  if (!end) return { plan, addon, allowed: false, reason: "unpaid", due: null }; // nothing paid for: it comes with the next plan payment
  const from = new Date(Math.max(now.getTime(), paid));
  return { plan, addon, allowed: false, reason: "unpaid", due: { ghs: partPeriodGhs(from, end), months: monthsBetween(from, end), until: end.toISOString() } };
}

/** Do this church's texts go out under its own approved name? (Max, or Pro with the add-on paid.) */
export async function senderIdInUse(churchId: string): Promise<boolean> {
  return ttlCached(`sender-in-use:${churchId}`, 60_000, async () => (await senderAddonStatus(churchId)).allowed);
}

export function forgetSenderIdInUse(churchId: string) {
  ttlInvalidate(`sender-in-use:${churchId}`);
}
