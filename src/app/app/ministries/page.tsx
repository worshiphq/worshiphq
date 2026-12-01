import { redirect } from "next/navigation";
import { requireModule } from "@/lib/auth";
import { canManage } from "@/lib/permissions";
import { db } from "@/lib/db";
import { PageHeader } from "@/components/app/page-header";
import { MinistriesClient } from "@/components/app/ministries-client";

export const metadata = { title: "Ministries" };

export default async function MinistriesPage() {
  const session = await requireModule("ministries");
  const church = await db.church.findUnique({ where: { id: session.churchId }, select: { ministriesEnabled: true, ministriesMax: true } });
  // The plan lock is handled by requireModule; this is the per-church SuperAdmin approval.
  if (!church?.ministriesEnabled) redirect("/app");

  const ministries = await db.ministry.findMany({
    where: { churchId: session.churchId },
    orderBy: [{ archivedAt: "asc" }, { createdAt: "asc" }],
    select: { id: true, name: true, meetingNote: true, archivedAt: true, _count: { select: { members: true } } },
  });

  return (
    <div>
      <PageHeader
        title="Ministries"
        description="A ministry or group under your church that meets on its own - its own members now, with its own attendance and more coming. Each ministry you create, you name yourself."
      />
      <MinistriesClient
        ministries={ministries.map((m) => ({ id: m.id, name: m.name, meetingNote: m.meetingNote, archived: !!m.archivedAt, members: m._count.members }))}
        max={church.ministriesMax}
        canManage={canManage(session, "ministries") && !session.isDemo}
      />
    </div>
  );
}
