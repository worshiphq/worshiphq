import { notFound, redirect } from "next/navigation";
import Link from "@/components/ui/app-link";
import { ChevronLeft } from "lucide-react";
import { Prisma } from "@prisma/client";
import { requireModule } from "@/lib/auth";
import { canEdit } from "@/lib/permissions";
import { db } from "@/lib/db";
import { queryPeople } from "@/lib/data/people";
import { getCategoriesForForm } from "@/lib/members/categories";
import { getFormDefinition, questionFields } from "@/lib/forms/registration";
import { leaderTitleList } from "@/lib/leader-titles";
import { PeopleClient } from "@/components/app/people-client";
import { MinistryWorkspace } from "@/components/app/ministry-workspace";
import { churchHasFeature } from "@/lib/plan-gate-server";

export const metadata = { title: "Ministry" };

const ADULT: Prisma.PersonWhereInput = { OR: [{ ageGroup: null }, { ageGroup: "adult" }] };

export default async function MinistryWorkspacePage({ params }: { params: Promise<{ id: string }> }) {
  const session = await requireModule("ministries");
  const { id } = await params;
  const church = await db.church.findUnique({ where: { id: session.churchId }, select: { ministriesEnabled: true, registrationFields: true, ageTeenMax: true, ageYouthOn: true, ageYouthMax: true, ageYouthLabel: true, leaderTitles: true } });
  if (!church?.ministriesEnabled) redirect("/app");
  const ministry = await db.ministry.findFirst({ where: { id, churchId: session.churchId }, select: { id: true, name: true, meetingNote: true } });
  if (!ministry) notFound();

  const mem: Prisma.PersonWhereInput = { churchId: session.churchId, ministryLinks: { some: { ministryId: ministry.id } } };
  const [first, departments, categories, groups, counts, hasSms] = await Promise.all([
    queryPeople(session.churchId, { tab: "adult", q: "", page: 1, ministryId: ministry.id }),
    db.department.findMany({ where: { churchId: session.churchId }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
    getCategoriesForForm(session.churchId),
    db.group.findMany({ where: { churchId: session.churchId, isActive: true }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
    Promise.all([
      db.person.count({ where: mem }),
      db.person.count({ where: { ...mem, ...ADULT } }),
      db.person.count({ where: { ...mem, ageGroup: "teen" } }),
      db.person.count({ where: { ...mem, ageGroup: "child" } }),
      db.person.count({ where: { ...mem, status: "active", ...ADULT } }),
      db.person.count({ where: { ...mem, status: "visitor", ...ADULT } }),
    ]),
    churchHasFeature(session.churchId, "sms"),
  ]);
  const [totalAll, adults, teens, children, active, visitors] = counts;
  const stats = { totalAll, adults, teens, children, active, visitors, departments: departments.length, visitorRecords: 0 };
  const formFields = questionFields(getFormDefinition(church.registrationFields ?? null));
  const editable = canEdit(session, "ministries") && !session.isDemo;

  return (
    <div className="space-y-5">
      <div><Link href="/app/ministries" className="inline-flex items-center gap-1 text-sm text-ink-muted hover:text-ink"><ChevronLeft className="size-4" /> All ministries</Link></div>
      <div>
        <h1 className="font-display text-2xl font-bold text-ink">{ministry.name}</h1>
        {ministry.meetingNote && <p className="text-sm text-ink-muted">{ministry.meetingNote}</p>}
      </div>
      <MinistryWorkspace
        ministry={ministry}
        hasSms={hasSms}
        canManage={editable}
        membersTab={
          <PeopleClient
            people={first.rows}
            total={first.total}
            stats={stats}
            canWrite={editable}
            canDelete={editable}
            departments={departments}
            groups={groups}
            formFields={formFields}
            categories={categories}
            leaderTitles={leaderTitleList(church.leaderTitles)}
            ministryId={ministry.id}
          />
        }
      />
    </div>
  );
}
