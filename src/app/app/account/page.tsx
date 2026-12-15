import { PageHeader } from "@/components/app/page-header";
import { roleLabel } from "@/lib/roles";
import { requireSession } from "@/lib/auth";
import { AccountForm } from "@/components/app/account-form";
import { db } from "@/lib/db";
import { AlertSettings } from "@/components/app/alert-settings";
import { PUSH_KINDS, hears } from "@/lib/notify/push-kinds";
import { pushPublicKey } from "@/lib/notify/push";
import { thisDeviceId } from "@/lib/notify/push-device";

export const metadata = { title: "My account" };

export default async function AccountPage() {
  const session = await requireSession();

  if (session.isDemo || session.impersonating) {
    return (
      <div>
        <PageHeader title="My account" description="Manage your profile and password." />
        <div className="rounded-2xl border border-dashed border-line p-8 text-sm text-ink-faint">
          Account editing isn&rsquo;t available in the demo / support view.
        </div>
      </div>
    );
  }

  const user = await db.user.findUnique({
    where: { id: session.userId },
    select: { phone: true, phoneVerified: true, passwordHash: true, notificationPref: { select: { muted: true } }, pushSubscriptions: { orderBy: { createdAt: "desc" }, select: { id: true, device: true, createdAt: true } } },
  });
  const here = await thisDeviceId();
  const muted = user?.notificationPref?.muted ?? [];
  const who = { role: session.role, custom: !!session.customRole, access: { sections: session.sections, exactSections: !!session.exactSections } };
  const kinds = PUSH_KINDS.filter((k) => hears(k.key, who)).map((k) => ({ key: k.key, label: k.label, hint: k.hint, on: !muted.includes(k.key) }));

  return (
    <div>
      <PageHeader title="My account" description="Update your name, photo and password." />
      <AccountForm
        name={session.name}
        email={session.email}
        role={session.customRole ?? roleLabel(session.role)}
        photoUrl={session.avatarUrl ?? null}
        phone={user?.phone ?? null}
        phoneVerified={user?.phoneVerified ?? false}
        hasPassword={!!user?.passwordHash}
      />
      <div className="mt-6 max-w-2xl">
        <AlertSettings
          ready={!!pushPublicKey()} kinds={kinds}
          devices={(user?.pushSubscriptions ?? []).map((d) => ({ id: d.id, device: d.device, here: d.id === here, since: d.createdAt.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) }))}
        />
      </div>
    </div>
  );
}
