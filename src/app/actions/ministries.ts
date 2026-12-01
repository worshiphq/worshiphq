"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { getSession } from "@/lib/auth";
import { canManage, hasSection } from "@/lib/permissions";
import { planHasFeature } from "@/lib/plan-gate";
import { getChurchPlan } from "@/lib/plan-gate-server";
import { getPlatformConfig } from "@/lib/data/platform-config";
import { audit } from "@/lib/audit";
import { nextMemberId } from "@/lib/members/helpers";
import { memberLimitError } from "@/lib/member-limit";
import { normalisePhone } from "@/lib/phone";

type Result = { ok: true; message?: string; id?: string } | { ok: false; error: string };
const str = (v: FormDataEntryValue | null | undefined, max = 120) => String(v ?? "").trim().slice(0, max);

/** Who can run Ministries: the section, on a Max church SuperAdmin has approved. */
async function actor() {
  const session = await getSession();
  if (!session) return { error: "Please sign in again." } as const;
  if (!hasSection(session, "ministries") || !canManage(session, "ministries")) return { error: "You do not manage Ministries." } as const;
  if (session.isDemo) return { error: "This is the read-only demo." } as const;
  const church = await db.church.findUnique({ where: { id: session.churchId }, select: { ministriesEnabled: true, ministriesMax: true } });
  if (!church?.ministriesEnabled) return { error: "Ministries is not switched on for your church. Please contact WorshipHQ support." } as const;
  const [plan, cfg] = await Promise.all([getChurchPlan(session.churchId), getPlatformConfig()]);
  if (!planHasFeature(plan, "ministries", cfg.planTable)) return { error: "Ministries is part of the Max plan." } as const;
  return { session, max: church.ministriesMax } as const;
}

export async function createMinistry(name: string, meetingNote: string): Promise<Result> {
  const a = await actor();
  if ("error" in a) return { ok: false, error: a.error! };
  const s = a.session;
  const nm = str(name, 80);
  if (!nm) return { ok: false, error: "Give the ministry a name." };
  const live = await db.ministry.count({ where: { churchId: s.churchId, archivedAt: null } });
  if (a.max && live >= a.max) return { ok: false, error: `Your church is approved for ${a.max} ministr${a.max === 1 ? "y" : "ies"}. Archive one, or ask WorshipHQ support to raise it.` };
  const m = await db.ministry.create({ data: { churchId: s.churchId, name: nm, meetingNote: str(meetingNote, 120) || null } });
  await audit(s, "create", "ministry", `Created ministry "${nm}"`, m.id);
  revalidatePath("/app/ministries");
  return { ok: true, id: m.id, message: `"${nm}" created` };
}

export async function updateMinistry(id: string, name: string, meetingNote: string): Promise<Result> {
  const a = await actor();
  if ("error" in a) return { ok: false, error: a.error! };
  const s = a.session;
  const nm = str(name, 80);
  if (!nm) return { ok: false, error: "Give the ministry a name." };
  const m = await db.ministry.findFirst({ where: { id: str(id, 40), churchId: s.churchId }, select: { id: true } });
  if (!m) return { ok: false, error: "That ministry was not found." };
  await db.ministry.update({ where: { id: m.id }, data: { name: nm, meetingNote: str(meetingNote, 120) || null } });
  await audit(s, "update", "ministry", `Renamed ministry to "${nm}"`, m.id);
  revalidatePath("/app/ministries");
  return { ok: true, message: "Saved" };
}

export async function setMinistryArchived(id: string, archived: boolean): Promise<Result> {
  const a = await actor();
  if ("error" in a) return { ok: false, error: a.error! };
  const s = a.session;
  const m = await db.ministry.findFirst({ where: { id: str(id, 40), churchId: s.churchId }, select: { id: true, name: true } });
  if (!m) return { ok: false, error: "That ministry was not found." };
  await db.ministry.update({ where: { id: m.id }, data: { archivedAt: archived ? new Date() : null } });
  await audit(s, "update", "ministry", `${archived ? "Archived" : "Restored"} ministry "${m.name}"`, m.id);
  revalidatePath("/app/ministries");
  return { ok: true, message: archived ? "Ministry archived" : "Ministry restored" };
}

/** Attach existing church members to a ministry (they stay on the main roll). */
export async function addMinistryMembers(ministryId: string, personIds: string[]): Promise<Result> {
  const a = await actor();
  if ("error" in a) return { ok: false, error: a.error! };
  const s = a.session;
  const m = await db.ministry.findFirst({ where: { id: str(ministryId, 40), churchId: s.churchId }, select: { id: true } });
  if (!m) return { ok: false, error: "That ministry was not found." };
  const ids = [...new Set((personIds ?? []).map((x) => String(x)).filter(Boolean))].slice(0, 500);
  if (!ids.length) return { ok: false, error: "Choose at least one person." };
  const people = await db.person.findMany({ where: { id: { in: ids }, churchId: s.churchId }, select: { id: true } });
  if (!people.length) return { ok: false, error: "None of those people were found." };
  let added = 0;
  for (const p of people) {
    try {
      await db.ministryMember.create({ data: { churchId: s.churchId, ministryId: m.id, personId: p.id, ministryOnly: false } });
      added++;
    } catch { /* already in the ministry */ }
  }
  await audit(s, "update", "ministry", `Added ${added} member${added === 1 ? "" : "s"} to a ministry`, m.id);
  revalidatePath("/app/ministries");
  return { ok: true, message: added ? `${added} added` : "They are already in this ministry" };
}

/** Register a brand-new person who only comes to this ministry. They become a Person tagged ministryOnly. */
export async function registerMinistryPerson(ministryId: string, input: { firstName: string; lastName: string; phone: string }): Promise<Result> {
  const a = await actor();
  if ("error" in a) return { ok: false, error: a.error! };
  const s = a.session;
  const m = await db.ministry.findFirst({ where: { id: str(ministryId, 40), churchId: s.churchId }, select: { id: true } });
  if (!m) return { ok: false, error: "That ministry was not found." };
  const firstName = str(input.firstName, 60);
  const lastName = str(input.lastName, 60);
  if (!firstName || !lastName) return { ok: false, error: "Enter a first and last name." };
  const full = await memberLimitError(s.churchId);
  if (full) return { ok: false, error: full };
  const phone = input.phone ? (normalisePhone(String(input.phone)) || String(input.phone).trim().slice(0, 30)) : null;
  const memberId = await nextMemberId(s.churchId);
  const person = await db.person.create({ data: { churchId: s.churchId, firstName, lastName, phone, status: "active", memberId } });
  await db.ministryMember.create({ data: { churchId: s.churchId, ministryId: m.id, personId: person.id, ministryOnly: true } });
  await audit(s, "create", "ministry", `Registered ${firstName} ${lastName} for a ministry`, m.id);
  revalidatePath("/app/ministries");
  return { ok: true, id: person.id, message: `${firstName} added` };
}

export async function removeMinistryMember(ministryId: string, personId: string): Promise<Result> {
  const a = await actor();
  if ("error" in a) return { ok: false, error: a.error! };
  const s = a.session;
  const link = await db.ministryMember.findFirst({ where: { churchId: s.churchId, ministryId: str(ministryId, 40), personId: str(personId, 40) }, select: { id: true } });
  if (!link) return { ok: false, error: "They are not in this ministry." };
  await db.ministryMember.delete({ where: { id: link.id } });
  await audit(s, "delete", "ministry", "Removed a member from a ministry", str(ministryId, 40));
  revalidatePath("/app/ministries");
  return { ok: true, message: "Removed from the ministry" };
}

/** People for the "add existing member" picker: church members not already in this ministry. */
export async function searchMinistryCandidates(ministryId: string, search: string): Promise<{ value: string; label: string; sub?: string }[]> {
  const a = await actor();
  if ("error" in a) return [];
  const s = a.session;
  const inMinistry = (await db.ministryMember.findMany({ where: { ministryId: str(ministryId, 40), churchId: s.churchId }, select: { personId: true } })).map((r) => r.personId);
  const q = String(search ?? "").trim().slice(0, 60);
  const people = await db.person.findMany({
    where: {
      churchId: s.churchId, status: "active", id: { notIn: inMinistry.length ? inMinistry : ["-"] },
      ...(q ? { OR: [{ firstName: { contains: q, mode: "insensitive" } }, { lastName: { contains: q, mode: "insensitive" } }, { phone: { contains: q } }, { memberId: { contains: q, mode: "insensitive" } }] } : {}),
    },
    select: { id: true, firstName: true, lastName: true, phone: true, memberId: true },
    orderBy: [{ firstName: "asc" }],
    take: 20,
  });
  return people.map((p) => ({ value: p.id, label: `${p.firstName} ${p.lastName}`.trim(), sub: p.memberId || p.phone || undefined }));
}

export type MinistryMemberRow = { personId: string; name: string; memberId: string | null; phone: string | null; ministryOnly: boolean };

/** The people in a ministry (for the manage panel). */
export async function listMinistryMembers(ministryId: string): Promise<MinistryMemberRow[]> {
  const a = await actor();
  if ("error" in a) return [];
  const rows = await db.ministryMember.findMany({
    where: { churchId: a.session.churchId, ministryId: str(ministryId, 40) },
    orderBy: { createdAt: "desc" },
    select: { ministryOnly: true, person: { select: { id: true, firstName: true, lastName: true, memberId: true, phone: true } } },
  });
  return rows.map((r) => ({ personId: r.person.id, name: `${r.person.firstName} ${r.person.lastName}`.trim(), memberId: r.person.memberId, phone: r.person.phone, ministryOnly: r.ministryOnly }));
}
