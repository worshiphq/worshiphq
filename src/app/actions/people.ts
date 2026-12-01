"use server";

import { revalidatePath } from "next/cache";
import { Prisma } from "@prisma/client";
import { memberLimitError } from "@/lib/member-limit";
import { invalidateMemberLock, isPersonLocked } from "@/lib/member-lock";
import { db } from "@/lib/db";
import { requireSession, assertCanWrite, assertCanDelete, assertPlanFeature } from "@/lib/auth";
import { getFormDefinition, questionFields } from "@/lib/forms/registration";
import { buildPersonData } from "@/lib/forms/person-data";
import { nextMemberId, resolveDepartmentIds, resolveGroupIds } from "@/lib/members/helpers";
import { logAudit } from "@/lib/audit";
import { getPersonFull, queryPeople, queryPeopleIds, type PeopleQuery } from "@/lib/data/people";
import { RecycleBin } from "@/lib/recycle-bin";
import { saveMemberCategoryChoices } from "@/lib/members/categories";
import { cleanLeaderTitle, leaderTitleList } from "@/lib/leader-titles";
import type { PersonStatus } from "@prisma/client";

/**
 * The leadership label from the member form. "Add a new title" sends the new wording in its own box; a title the church has
 * not used before is added to its list, so it is there to pick next time.
 */
async function resolveLeaderTitle(churchId: string, formData: FormData): Promise<string | null> {
  let title = String(formData.get("leaderTitle") ?? "").trim();
  if (title === "__new__") title = String(formData.get("leaderTitleNew") ?? "");
  title = cleanLeaderTitle(title);
  if (!title) return null;
  const church = await db.church.findUnique({ where: { id: churchId }, select: { leaderTitles: true } });
  const list = leaderTitleList(church?.leaderTitles);
  if (!list.some((t) => t.toLowerCase() === title.toLowerCase())) {
    await db.church.update({ where: { id: churchId }, data: { leaderTitles: [...list, title] } });
  }
  return title;
}

async function formFields(churchId: string) {
  const church = await db.church.findUnique({
    where: { id: churchId },
    select: { registrationFields: true },
  });
  return questionFields(getFormDefinition(church?.registrationFields ?? null));
}

export async function createPerson(formData: FormData) {
  const session = await requireSession();
  assertCanWrite(session, "people");

  const fields = await formFields(session.churchId);
  const { data, customFields, departmentNames } = await buildPersonData(fields, formData);
  if (!data.firstName || !data.lastName) return { ok: false as const };

  // Visitors are never created here. They belong in Visitors, which records why they came and
  // raises a follow-up - a member row with the visitor flag gives them neither. Anything asking
  // for one from this form becomes a member, so the plan limit always applies.
  const requested = String(formData.get("status") ?? "active") as PersonStatus;
  const status: PersonStatus = requested === "visitor" ? "active" : requested || "active";
  const full = await memberLimitError(session.churchId);
  if (full) return { ok: false as const, error: full };
  const leaderTitle = await resolveLeaderTitle(session.churchId, formData);
  const featured = formData.get("featured") === "true";
  const deptIds = await resolveDepartmentIds(session.churchId, departmentNames);
  const adminGroups = await resolveGroupIds(session.churchId, formData.getAll("groups").map(String));
  const memberId = await nextMemberId(session.churchId);

  const person = await db.person.create({
    data: {
      ...(data as Prisma.PersonCreateInput),
      church: { connect: { id: session.churchId } },
      branch: session.branchId ? { connect: { id: session.branchId } } : undefined,
      status,
      leaderTitle,
      featured,
      memberId,
      ...(Object.keys(customFields).length ? { customFields } : {}),
      ...(deptIds.length
        ? { departments: { connect: deptIds.map((id) => ({ id })) }, department: { connect: { id: deptIds[0] } } }
        : {}),
      ...(adminGroups.length ? { groups: { connect: adminGroups.map((id) => ({ id })) } } : {}),
    },
  });

  // Added from a ministry workspace: link the new person to that ministry too (they stay on the main roll).
  const ministryId = String(formData.get("ministryId") ?? "").trim().slice(0, 40);
  if (ministryId) {
    const m = await db.ministry.findFirst({ where: { id: ministryId, churchId: session.churchId }, select: { id: true } }).catch(() => null);
    if (m) await db.ministryMember.create({ data: { churchId: session.churchId, ministryId: m.id, personId: person.id, ministryOnly: false } }).catch(() => {});
  }

  await saveMemberCategoryChoices(session.churchId, person.id, formData);
  invalidateMemberLock(session.churchId);
  // Keep the church's face, palm and fingerprint devices in step (never throws).
  await (await import("@/lib/devices/sync")).queueMemberSync(session.churchId, [person.id]);
  // Groups that fill themselves from a form answer (e.g. Day Born cell groups).
  await (await import("@/lib/groups/auto-rule")).applyGroupRules(session.churchId, [person.id]);
  await logAudit({ churchId: session.churchId, userId: session.userId, action: "create", entity: "person", entityId: person.id, detail: `Added ${data.firstName} ${data.lastName}` });
  revalidatePath("/app/people");
  revalidatePath("/app");
  return { ok: true as const, personId: person.id, name: `${data.firstName} ${data.lastName}` };
}

/** useActionState wrapper so the admin add-member modal can grab the new
 *  personId and offer fingerprint enrollment right after saving. */
export async function createPersonState(_prev: unknown, formData: FormData) {
  return createPerson(formData);
}

export async function updatePerson(formData: FormData) {
  const session = await requireSession();
  assertCanWrite(session, "people");
  const id = String(formData.get("id") ?? "");
  if (!id) return;

  // Ensure the record belongs to this church before touching relations.
  const existing = await db.person.findFirst({ where: { id, churchId: session.churchId }, select: { id: true, status: true } });
  if (!existing) return;
  // Locked by the plan's member limit: the profile is read-only until the church renews, upgrades or removes people.
  if (await isPersonLocked(session.churchId, id)) return;

  const fields = await formFields(session.churchId);
  const { data, customFields, departmentNames } = await buildPersonData(fields, formData);
  const status = (String(formData.get("status") ?? "active") as PersonStatus) || "active";
  const leaderTitle = await resolveLeaderTitle(session.churchId, formData);
  const featured = formData.get("featured") === "true";
  const deptIds = await resolveDepartmentIds(session.churchId, departmentNames);
  // The edit form always includes the groups section, so what it sends is the full list.
  const groupSet = formData.get("groupsForm")
    ? { groups: { set: (await resolveGroupIds(session.churchId, formData.getAll("groups").map(String))).map((g) => ({ id: g })) } }
    : {};

  // Admin-editable member ID (unique per church).
  const memberId = String(formData.get("memberId") ?? "").trim() || null;

  // Returning to active clears the "we miss you" dedupe guard, so a future
  // lapse is free to text them again instead of staying silenced forever.
  let statusFields: { status: PersonStatus; lapsedSmsSentAt?: null } = status === "active" ? { status, lapsedSmsSentAt: null } : { status };
  // A visitor only becomes a member if the plan has room; otherwise they stay a visitor.
  if (existing.status === "visitor" && status !== "visitor" && (await memberLimitError(session.churchId))) {
    statusFields = { status: "visitor" as PersonStatus };
  }

  try {
    await db.person.update({
      where: { id },
      data: {
        ...(data as Prisma.PersonUpdateInput),
        ...statusFields,
        leaderTitle,
        featured,
        memberId,
        ...(Object.keys(customFields).length ? { customFields } : {}),
        departments: { set: deptIds.map((d) => ({ id: d })) },
        department: deptIds.length ? { connect: { id: deptIds[0] } } : { disconnect: true },
        ...groupSet,
      },
    });
  } catch {
    // Likely a duplicate member ID - retry without changing it.
    await db.person.update({
      where: { id },
      data: {
        ...(data as Prisma.PersonUpdateInput),
        ...statusFields,
        leaderTitle,
        featured,
        ...(Object.keys(customFields).length ? { customFields } : {}),
        departments: { set: deptIds.map((d) => ({ id: d })) },
        department: deptIds.length ? { connect: { id: deptIds[0] } } : { disconnect: true },
        ...groupSet,
      },
    });
  }
  await saveMemberCategoryChoices(session.churchId, id, formData);
  // Keep the church's face, palm and fingerprint devices in step (never throws).
  await (await import("@/lib/devices/sync")).queueMemberSync(session.churchId, [id]);
  // Groups that fill themselves from a form answer (e.g. Day Born cell groups).
  await (await import("@/lib/groups/auto-rule")).applyGroupRules(session.churchId, [id]);

  revalidatePath("/app/people");
  revalidatePath("/app");
}

export async function deletePerson(id: string) {
  const session = await requireSession();
  assertCanDelete(session);
  const person = await db.person.findFirst({ where: { id, churchId: session.churchId }, select: { firstName: true, lastName: true } });
  await RecycleBin.capturePerson(session, id);
  await db.person.deleteMany({ where: { id, churchId: session.churchId } });
  invalidateMemberLock(session.churchId);
  // Keep the church's face, palm and fingerprint devices in step (never throws).
  await (await import("@/lib/devices/sync")).queueMemberSync(session.churchId, [id]);
  if (person) await logAudit({ churchId: session.churchId, userId: session.userId, action: "delete", entity: "person", entityId: id, detail: `Deleted ${person.firstName} ${person.lastName}` });
  revalidatePath("/app/people");
  revalidatePath("/app");
}

/**
 * Give every member who has no member ID one, so a card can be printed for them. Members added since IDs
 * existed already have one; this covers people imported or added before that. Oldest first, so the numbers
 * follow the order people joined.
 */
export async function issueMissingMemberIds() {
  const session = await requireSession();
  assertCanWrite(session, "people");
  assertPlanFeature(session, "member-ids");

  const missing = await db.person.findMany({
    where: { churchId: session.churchId, memberId: null, status: { not: "visitor" } },
    select: { id: true },
    orderBy: { joinedAt: "asc" },
    take: 1000,
  });
  let issued = 0;
  for (const p of missing) {
    const memberId = await nextMemberId(session.churchId);
    // Only fills a gap: a person who got an ID in the meantime is left exactly as they are.
    const res = await db.person.updateMany({ where: { id: p.id, churchId: session.churchId, memberId: null }, data: { memberId } });
    issued += res.count;
  }
  // Keep the church's face, palm and fingerprint devices in step (never throws).
  await (await import("@/lib/devices/sync")).queueMemberSync(session.churchId, missing.map((p) => p.id));
  revalidatePath("/app/people");
  revalidatePath("/app/people/id-cards");
  return { issued };
}

/** One person with every field, loaded when their profile or edit form is opened from the People list. */
export async function loadPerson(id: string) {
  const session = await requireSession();
  if (!session.isDemo && !session.impersonating && session.sections && !session.sections.includes("people")) throw new Error("Not allowed.");
  return getPersonFull(session.churchId, id);
}

/** One page of the People list for a search and filters, answered by the database. Called as the user types. */
export async function searchPeople(query: PeopleQuery) {
  const session = await requireSession();
  if (!session.isDemo && !session.impersonating && session.sections && !session.sections.includes("people")) throw new Error("Not allowed.");
  return queryPeople(session.churchId, query);
}

/** Every id matching the People search and filters, for "Select all that match". */
export async function peopleIdsMatching(query: PeopleQuery) {
  const session = await requireSession();
  if (!session.isDemo && !session.impersonating && session.sections && !session.sections.includes("people")) throw new Error("Not allowed.");
  return queryPeopleIds(session.churchId, query);
}

/**
 * Delete several people at once. Each one goes to the Recycle Bin first, exactly like deleting one, so a mistake
 * can be restored. Called in small batches by the People page so it can show progress.
 */
export async function deletePeople(ids: string[]): Promise<{ ok: true; deleted: number } | { ok: false; error: string }> {
  const session = await requireSession();
  try {
    assertCanDelete(session);
  } catch {
    return { ok: false, error: "You don't have permission to delete people." };
  }
  if (!session.isDemo && !session.impersonating && session.sections && !session.sections.includes("people")) return { ok: false, error: "Not allowed." };
  const unique = [...new Set(ids.filter((x) => typeof x === "string"))].slice(0, 50);
  if (!unique.length) return { ok: true, deleted: 0 };
  const people = await db.person.findMany({ where: { id: { in: unique }, churchId: session.churchId }, select: { id: true, firstName: true, lastName: true } });
  let deleted = 0;
  for (const p of people) {
    await RecycleBin.capturePerson(session, p.id);
    const r = await db.person.deleteMany({ where: { id: p.id, churchId: session.churchId } });
    if (r.count) {
      deleted++;
      await logAudit({ churchId: session.churchId, userId: session.userId, action: "delete", entity: "person", entityId: p.id, detail: `Deleted ${p.firstName} ${p.lastName} (bulk)` });
    }
  }
  if (deleted) invalidateMemberLock(session.churchId);
  if (deleted) await (await import("@/lib/devices/sync")).queueMemberSync(session.churchId, people.map((p) => p.id));
  return { ok: true, deleted };
}

/** After a bulk delete finishes: refresh the People page and the dashboard once. */
export async function afterDeletePeople() {
  await requireSession();
  revalidatePath("/app/people");
  revalidatePath("/app");
}
