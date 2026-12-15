import { ListedNote } from "@/components/admin/listed-note";
import { requireSuperAdmin } from "@/lib/auth";
import { getOutreachData } from "@/app/actions/admin-outreach";
import { AdminShell } from "@/components/admin/admin-shell";
import { OutreachClient } from "@/components/admin/outreach-client";

export const metadata = { title: "Outreach" };

export default async function AdminOutreachPage({ searchParams }: { searchParams: Promise<{ pick?: string }> }) {
  const sa = await requireSuperAdmin();
  const data = await getOutreachData();
  // From SuperAdmin › Usage: those churches arrive already ticked.
  const pick = ((await searchParams).pick ?? "").split(",").filter(Boolean).slice(0, 1000);
  return (
    <AdminShell email={sa.email} isOwner={sa.role === "owner"}>
      <ListedNote />
      <OutreachClient data={data} preselect={pick} />
    </AdminShell>
  );
}
