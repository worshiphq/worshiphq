import "server-only";
import { db } from "@/lib/db";

/**
 * SuperAdmin › Usage. One row per person, per day, per part of the app ("login" counts sign-ins).
 * Never throws: usage tracking must never get in the way of the church using WorshipHQ.
 */
export async function recordUsage(opts: { churchId: string; userId: string; feature: string; device?: string | null }) {
  const now = new Date();
  const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const device = opts.device === "phone" || opts.device === "computer" ? opts.device : null;
  try {
    await db.usageDay.upsert({
      where: { userId_day_feature: { userId: opts.userId, day, feature: opts.feature } },
      create: { churchId: opts.churchId, userId: opts.userId, day, feature: opts.feature, device, lastAt: now },
      update: { count: { increment: 1 }, lastAt: now, ...(device ? { device } : {}) },
    });
  } catch {
    // The table may not exist yet, or a race created the row first. Either way, carry on.
  }
}

/** A sign-in by a church user (not SuperAdmin support, not the demo). */
export async function recordSignIn(userId: string) {
  try {
    const u = await db.user.findUnique({ where: { id: userId }, select: { churchId: true, church: { select: { isDemo: true } } } });
    if (!u || u.church.isDemo) return;
    await recordUsage({ churchId: u.churchId, userId, feature: "login" });
  } catch { /* never block sign-in */ }
}
