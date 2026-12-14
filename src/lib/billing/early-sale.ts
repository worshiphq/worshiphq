import "server-only";
import { db } from "@/lib/db";
import type { Promotions } from "@/lib/promotions";

/** Coupons made by scripts/xmas-renewal-extension.ts carry this note. Holding one = early access to the sale. */
export const EARLY_SALE_NOTE = "Christmas early access (xmas-renewal-extension)";

/**
 * Early access to the Christmas plan sale for a chosen few churches (the December renewals we extended).
 * For those churches the sale window starts today instead of its public start date, so they get the sale
 * price automatically, with no code to type. Everyone else sees the promotions exactly as set. Server-only:
 * the list of churches is never sent to a browser.
 */
export async function promotionsFor(churchId: string | null | undefined, p: Promotions, now = new Date()): Promise<Promotions> {
  if (!churchId || !p.planSale.on) return p;
  const today = now.toISOString().slice(0, 10);
  if (p.planSale.start <= today) return p;
  const early = await db.coupon.findFirst({ where: { churchId, note: EARLY_SALE_NOTE }, select: { id: true } });
  return early ? { ...p, planSale: { ...p.planSale, start: today } } : p;
}
