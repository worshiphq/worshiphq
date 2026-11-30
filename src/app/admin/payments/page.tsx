import { requireSuperAdmin } from "@/lib/auth";
import { AdminShell } from "@/components/admin/admin-shell";
import { PaymentRequestsManager } from "@/components/admin/payment-requests";
import { CollectionsSwitch } from "@/components/admin/collections-switch";
import { HubtelSetupCard } from "@/components/admin/hubtel-setup";
import { NotifyGivingPause } from "@/components/admin/notify-giving-pause";
import { db } from "@/lib/db";
import { getGivingSettings } from "@/lib/giving/settings";
import { getPlatformConfig } from "@/lib/data/platform-config";
import { getCollectionProvider } from "@/lib/billing/collection-provider";
import { features } from "@/lib/env";

export default async function AdminPaymentsPage() {
  const sa = await requireSuperAdmin();
  const [requests, cfg] = await Promise.all([
    db.paymentRequest.findMany({
      orderBy: { createdAt: "desc" },
      include: { church: { select: { name: true, slug: true, paystackSubaccountCode: true, givingBlocked: true } } },
    }),
    db.platformConfig.findUnique({
      where: { id: "default" },
      select: { givingPlatformPercent: true, givingDonorBearsFee: true, paystackFeePercent: true },
    }),
  ]);

  const collectionProvider = await getCollectionProvider();
  // Hubtel payments from the last 7 days without a final answer (or held for review), newest first.
  const openHubtel = await db.paymentIntent.findMany({
    where: { provider: "hubtel", status: { in: ["pending", "expired", "failed", "review"] }, createdAt: { gte: new Date(Date.now() - 7 * 86_400_000) } },
    orderBy: { createdAt: "desc" }, take: 30,
  }).catch(() => []);
  const churchNames = new Map((await db.church.findMany({ where: { id: { in: [...new Set(openHubtel.map((p) => p.churchId))] } }, select: { id: true, name: true } })).map((c) => [c.id, c.name]));
  const open = openHubtel.map((p) => {
    const ev = ((p.data as { hubtel?: { events?: { at: string; kind: string; detail: string }[] } } | null)?.hubtel?.events ?? []).at(-1);
    return { ref: p.clientReference, church: churchNames.get(p.churchId) ?? p.churchId, kind: p.kind, amountGhs: p.amountGhs, status: p.status, createdAt: p.createdAt.toISOString(), lastEvent: ev ? `${ev.at.slice(0, 16).replace("T", " ")} ${ev.kind}: ${ev.detail}` : null };
  });
  const platform = await getPlatformConfig();
  const planPercents = Object.fromEntries(platform.planList.map((p) => [p.id, p.givingPercent])) as Record<string, number>;
  const planCaps = Object.fromEntries(platform.planList.map((p) => [p.id, p.givingCap])) as Record<string, number>;
  const planNames = Object.fromEntries(platform.planList.map((p) => [p.id, p.name])) as Record<string, string>;

  // How each church's giving fees work right now (its own choice, or the platform default).
  const settings = await Promise.all(requests.map((r) => getGivingSettings(r.churchId)));
  const withGiving = requests.map((r, i) => ({ ...r, giving: { mode: settings[i].mode, platformPercent: settings[i].platformPercent, custom: settings[i].custom, customPercent: settings[i].customPercent, planName: settings[i].planName } }));

  return (
    <AdminShell email={sa.email} isOwner={sa.role === "owner"}>
      <div className="mb-6">
        <h1 className="text-lg font-bold tracking-tight">Online Payment Requests</h1>
        <p className="text-sm text-slate-400">
          Churches requesting online payment setup. Review, verify, and create their Paystack subaccounts.
        </p>
      </div>
      <CollectionsSwitch current={collectionProvider} hubtelReady={features.hubtelPay} />
      <HubtelSetupCard open={open} />
      <NotifyGivingPause waiting={requests.filter((r) => ["pending", "scheduled", "in_progress"].includes(r.status)).length} />
      <PaymentRequestsManager
        requests={withGiving}
        planPercents={planPercents}
        planCaps={planCaps}
        planNames={planNames}
        fees={{
          platformPercent: cfg?.givingPlatformPercent ?? 0,
          donorBearsFee: cfg?.givingDonorBearsFee ?? true,
          paystackFeePercent: cfg?.paystackFeePercent ?? 1.95,
        }}
      />
    </AdminShell>
  );
}
