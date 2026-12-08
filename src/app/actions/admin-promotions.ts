"use server";

import { revalidatePath } from "next/cache";
import { requireSuperAdmin } from "@/lib/auth";
import { db } from "@/lib/db";
import { logAdminAction } from "@/lib/admin-audit";
import { invalidatePlatformConfig } from "@/lib/data/platform-config";
import { normalizePromotions, type Promotions } from "@/lib/promotions";

/** Opens WorshipHQ Live to everyone (or closes it again), straight away and without touching anything else on the page. */
export async function setLiveLaunched(on: boolean): Promise<{ ok: boolean; error?: string; installer?: boolean }> {
  await requireSuperAdmin();
  const { liveInstallerReady } = await import("@/lib/live-release");
  invalidatePlatformConfig();
  const row = await db.platformConfig.findUnique({ where: { id: "default" }, select: { promotions: true } });
  const p = normalizePromotions(row?.promotions);
  const next = { ...p, launch: { ...p.launch, on } };
  await logAdminAction("setLiveLaunched", { on });
  await db.platformConfig.upsert({ where: { id: "default" }, update: { promotions: next as object }, create: { id: "default", promotions: next as object } });
  invalidatePlatformConfig();
  revalidatePath("/admin/pricing");
  revalidatePath("/", "layout");
  return { ok: true, installer: await liveInstallerReady() };
}

/** SuperAdmin › Pricing › Promotions: save the plan step-up, free Media and Media discounts. */
export async function savePromotions(input: Promotions): Promise<{ ok: boolean; error?: string }> {
  await requireSuperAdmin();
  const p = normalizePromotions(input);
  const saved = await db.platformConfig.findUnique({ where: { id: "default" }, select: { promotions: true } });
  p.launch.on = normalizePromotions(saved?.promotions).launch.on;
  for (const w of [p.stepUp, p.mediaFree, p.mediaDiscount, p.planSale]) {
    if (w.end && w.end < w.start) return { ok: false, error: "An end date is before its start date." };
  }
  await logAdminAction("savePromotions", p as unknown as Record<string, unknown>);
  await db.platformConfig.upsert({
    where: { id: "default" },
    update: { promotions: p as object },
    create: { id: "default", promotions: p as object },
  });
  invalidatePlatformConfig();
  revalidatePath("/admin/pricing");
  // The launch, the prices and the free dates show on the public pages (menu, pricing, /live).
  revalidatePath("/", "layout");
  return { ok: true };
}

/**
 * The Christmas release in one go (SuperAdmin › Pricing). On: launch WorshipHQ Live, plan step-up 1 to 31 Dec, Live
 * free for every church until 4 Apr 2027, Max includes Live, plan trials off, the Live panel on. Off: only the December
 * part (step-up and panel); Live stays launched and free.
 */
export async function setChristmas(on: boolean): Promise<{ ok: boolean; error?: string }> {
  await requireSuperAdmin();
  const row = await db.platformConfig.findUnique({ where: { id: "default" }, select: { promotions: true } });
  const p = normalizePromotions(row?.promotions);
  const next: Promotions = on
    ? {
      ...p,
      launch: { ...p.launch, on: true },
      stepUp: { on: true, start: "2026-12-01", end: "2026-12-31" },
      mediaFree: { on: true, start: "2026-12-01", end: "2027-04-04", everyone: true },
      mediaDiscount: { ...p.mediaDiscount, on: false },
      maxIncludesLive: true,
    }
    : { ...p, stepUp: { ...p.stepUp, on: false } };
  await logAdminAction("setChristmas", { on });
  await db.platformConfig.upsert({ where: { id: "default" }, update: { promotions: next as object }, create: { id: "default", promotions: next as object } });

  const { getPlatformConfig } = await import("@/lib/data/platform-config");
  if (on) {
    invalidatePlatformConfig();
    const cfg = await getPlatformConfig();
    if (cfg.trials.enabled) {
      const { saveTrialSettings } = await import("@/lib/trials");
      await saveTrialSettings({ ...cfg.trials, enabled: false });
    }
  }
  const { getLiveAd, saveLiveAd } = await import("@/lib/live-ad");
  const ad = await getLiveAd();
  await saveLiveAd(on ? { ...ad, on: true, start: "2026-12-01", end: "2027-04-04" } : { ...ad, on: false });

  invalidatePlatformConfig();
  revalidatePath("/admin/pricing");
  revalidatePath("/", "layout");
  return { ok: true };
}
