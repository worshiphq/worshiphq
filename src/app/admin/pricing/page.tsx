import { LIVE_CHURCH } from "@/lib/live-church";
import { requireSuperAdmin } from "@/lib/auth";
import { wholePlatform } from "@/lib/private-churches";
import { AdminShell } from "@/components/admin/admin-shell";
import { PlanEditor } from "@/components/admin/plan-editor";
import { CouponManager } from "@/components/admin/coupon-manager";
import { SmsTierControl } from "@/components/admin/sms-tier-control";
import { getPlatformConfig } from "@/lib/data/platform-config";
import { PromotionsEditor } from "@/components/admin/promotions-editor";
import { ChristmasSwitch } from "@/components/admin/christmas-switch";
import { getLiveAd } from "@/lib/live-ad";
import { db } from "@/lib/db";

export default async function AdminPricingPage() {
  const sa = await requireSuperAdmin();
  const [config, coupons, churches, planGroups, allChurches] = await Promise.all([
    getPlatformConfig(),
    db.coupon.findMany({
      orderBy: { createdAt: "desc" },
      include: { church: { select: { name: true } } },
      take: 200,
    }),
    db.church.findMany({
      where: LIVE_CHURCH,
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    }),
    wholePlatform(() => db.subscription.groupBy({ by: ["plan"], where: { church: LIVE_CHURCH }, _count: { _all: true } })),
    wholePlatform(() => db.church.count({ where: LIVE_CHURCH })),
  ]);
  // Churches with no subscription row count as Free, which is what they get.
  const planCounts: Record<string, number> = {};
  for (const g of planGroups) planCounts[g.plan] = g._count._all;
  planCounts.free = (planCounts.free ?? 0) + (allChurches - planGroups.reduce((t, g) => t + g._count._all, 0));

  return (
    <AdminShell email={sa.email} isOwner={sa.role === "owner"}>
      <ChristmasSwitch state={await getLiveAd().then((ad) => ({
        launched: config.promotions.launch.on,
        stepUp: config.promotions.stepUp.on,
        liveFree: config.promotions.mediaFree.on && config.promotions.mediaFree.everyone,
        liveFreeEnd: config.promotions.mediaFree.end,
        maxIncludesLive: config.promotions.maxIncludesLive,
        trialsOff: !config.trials.enabled,
        panelOn: ad.on,
      }))} />

      <PlanEditor
        currency={config.currency}
        currencySymbol={config.currencySymbol}
        usdToGhsRate={config.usdToGhsRate}
        planList={config.planList}
        planCounts={planCounts}
      />

      <PromotionsEditor initial={config.promotions} />

      <SmsTierControl current={config.smsTier} />

      <CouponManager
        currencySymbol={config.currencySymbol}
        churches={churches}
        coupons={coupons.map((c) => ({
          id: c.id,
          code: c.code,
          discountType: c.discountType,
          discountValue: c.discountValue,
          plan: c.plan,
          interval: c.interval,
          churchName: c.church?.name ?? null,
          note: c.note,
          expiresAt: c.expiresAt?.toISOString() ?? null,
          usedAt: c.usedAt?.toISOString() ?? null,
          createdAt: c.createdAt.toISOString(),
        }))}
      />
    </AdminShell>
  );
}
