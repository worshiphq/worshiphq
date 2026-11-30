import { requireSuperAdmin } from "@/lib/auth";
import { getLiveAd } from "@/lib/live-ad";
import { getPlatformConfig } from "@/lib/data/platform-config";
import { AdminShell } from "@/components/admin/admin-shell";
import { LiveAdEditor } from "@/components/admin/live-ad-editor";

export const dynamic = "force-dynamic";
export const metadata = { title: "Live panel" };

/** SuperAdmin › Live panel: the WorshipHQ Live videos on the right of church dashboards. */
export default async function Page() {
  const sa = await requireSuperAdmin();
  const [ad, config] = await Promise.all([getLiveAd(), getPlatformConfig()]);
  return (
    <AdminShell email={sa.email} isOwner={sa.role === "owner"}>
      <div className="mx-auto max-w-5xl text-white">
        <h1 className="text-2xl font-bold">WorshipHQ Live panel</h1>
        <p className="mt-1 text-sm text-white/50">Short videos of WorshipHQ Live in use, shown on the right of every church&apos;s dashboard between the dates you choose.</p>
        <LiveAdEditor initial={ad} launched={config.promotions.launch.on} />
      </div>
    </AdminShell>
  );
}
