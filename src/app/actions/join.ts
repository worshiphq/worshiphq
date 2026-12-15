"use server";

import { churchHasFeature } from "@/lib/plan-gate-server";
import { redirect } from "next/navigation";
import { Prisma } from "@prisma/client";
import { memberLimitError } from "@/lib/member-limit";
import { db } from "@/lib/db";
import { getFormDefinition, getChildrenFormDefinition, getTeensFormDefinition, questionFields } from "@/lib/forms/registration";
import { buildPersonData } from "@/lib/forms/person-data";
import { nextMemberId, resolveDepartmentIds, resolveGroupIds } from "@/lib/members/helpers";
import { sendChurchSms } from "@/lib/sms/credits";
import { saveMemberCategoryChoices } from "@/lib/members/categories";
import { allowPublicSubmission, smsSafeName, firstWelcomeTo } from "@/lib/public-guard";

/**
 * Public self-registration. Uses the same shared form mapper as the admin add/
 * edit member form, so all three forms capture and store identical fields.
 */
export async function selfRegister(formData: FormData) {
  const churchSlug = String(formData.get("churchSlug") ?? "").trim();
  if (!churchSlug) return;

  const church = await db.church.findUnique({
    where: { slug: churchSlug },
    select: { id: true, suspended: true, name: true, isDemo: true, registrationFields: true, smsWelcomeMember: true },
  });
  if (!church || church.isDemo || church.suspended) return;
  if (!(await allowPublicSubmission("join", church.id))) return;

  if (await memberLimitError(church.id)) redirect(`/join/${churchSlug}/full`);

  const fields = questionFields(getFormDefinition(church.registrationFields));
  const { data, customFields, departmentNames, groupIds } = await buildPersonData(fields, formData);
  if (!data.firstName || !data.lastName) return;

  const deptIds = await resolveDepartmentIds(church.id, departmentNames);
  const pickedGroups = await resolveGroupIds(church.id, groupIds, { onlyOnForms: true });
  const memberId = await nextMemberId(church.id);

  const created = await db.person.create({
    data: {
      ...(data as Prisma.PersonCreateInput),
      church: { connect: { id: church.id } },
      status: "active",
      memberId,
      nationality: (data.nationality as string) ?? "Ghanaian",
      country: (data.country as string) ?? "Ghana",
      ...(Object.keys(customFields).length ? { customFields } : {}),
      ...(deptIds.length
        ? { departments: { connect: deptIds.map((id) => ({ id })) }, department: { connect: { id: deptIds[0] } } }
        : {}),
      ...(pickedGroups.length ? { groups: { connect: pickedGroups.map((id) => ({ id })) } } : {}),
    },
  });

  // Zone / fellowship choices, limited to the categories shown on the join form.
  await saveMemberCategoryChoices(church.id, created.id, formData, { joinFormOnly: true });
  // Keep the church's face, palm and fingerprint devices in step (never throws).
  await (await import("@/lib/devices/sync")).queueMemberSync(church.id, [created.id]);
  // Groups that fill themselves from a form answer (e.g. Day Born cell groups).
  await (await import("@/lib/groups/auto-rule")).applyGroupRules(church.id, [created.id]);

  // Optional: a follow-up task so someone personally welcomes them (church setting).
  const { createAutoFollowUp } = await import("@/lib/follow-ups/auto");
  await createAutoFollowUp({
    churchId: church.id,
    type: "new_member",
    personId: created.id,
    title: `Welcome and connect with ${data.firstName} ${data.lastName}`.trim(),
    dueInDays: 3,
  });

  // Optional welcome SMS to the new member (billed to the church's credits).
  const phone = typeof data.phone === "string" ? data.phone : "";
  const firstName = smsSafeName(String(data.firstName));
  if (church.smsWelcomeMember && phone && (await firstWelcomeTo(church.id, phone))) {
    await sendChurchSms(
      church.id,
      phone,
      `Welcome, ${firstName}! Thanks for registering. We're glad to have you in the family.`,
      { note: "Welcome (self-registration)" },
    );
  }

  await (await import("@/lib/notify/push")).pushToTeam(church.id, { kind: "registrations", title: "New member registered", body: `${data.firstName} ${data.lastName} just filled in your registration form.`, url: "/app/people" });

  redirect(`/join/${churchSlug}/thank-you`);
}

export async function registerChild(formData: FormData) {
  const churchSlug = String(formData.get("churchSlug") ?? "").trim();
  if (!churchSlug) return;
  // Defense in depth: the form's checkbox is `required`, but a direct POST
  // could skip it - a minor's record must never be created without it.
  if (formData.get("guardianConsent") !== "on") return;

  const church = await db.church.findUnique({
    where: { slug: churchSlug },
    select: { id: true, suspended: true, name: true, isDemo: true, childrenFormFields: true },
  });
  if (!church || church.isDemo || church.suspended) return;
  if (!(await churchHasFeature(church.id, "children-forms"))) return;
  if (!(await allowPublicSubmission("children", church.id))) return;
  if (await memberLimitError(church.id)) redirect(`/join/${churchSlug}/full`);

  const fields = questionFields(getChildrenFormDefinition(church.childrenFormFields));
  const { data, customFields } = await buildPersonData(fields, formData);
  if (!data.firstName || !data.lastName) return;

  const memberId = await nextMemberId(church.id);

  const child = await db.person.create({
    data: {
      ...(data as Prisma.PersonCreateInput),
      church: { connect: { id: church.id } },
      status: "active",
      memberId,
      ageGroup: "child",
      ...(Object.keys(customFields).length ? { customFields } : {}),
    },
  });
  // Keep the church's face, palm and fingerprint devices in step (never throws).
  await (await import("@/lib/devices/sync")).queueMemberSync(church.id, [child.id]);
  // Groups that fill themselves from a form answer (e.g. Day Born cell groups).
  await (await import("@/lib/groups/auto-rule")).applyGroupRules(church.id, [child.id]);

  await (await import("@/lib/notify/push")).pushToTeam(church.id, { kind: "registrations", title: "New child registered", body: `${data.firstName} ${data.lastName} was registered by a parent or guardian.`, url: "/app/children" });

  redirect(`/children/${churchSlug}/thank-you`);
}

export async function registerTeen(formData: FormData) {
  const churchSlug = String(formData.get("churchSlug") ?? "").trim();
  if (!churchSlug) return;
  // Defense in depth: the form's checkbox is `required`, but a direct POST
  // could skip it - a minor's record must never be created without it.
  if (formData.get("guardianConsent") !== "on") return;

  const church = await db.church.findUnique({
    where: { slug: churchSlug },
    select: { id: true, suspended: true, name: true, isDemo: true, teensFormFields: true },
  });
  if (!church || church.isDemo || church.suspended) return;
  if (!(await churchHasFeature(church.id, "teens-forms"))) return;
  if (!(await allowPublicSubmission("teens", church.id))) return;
  if (await memberLimitError(church.id)) redirect(`/join/${churchSlug}/full`);

  const fields = questionFields(getTeensFormDefinition(church.teensFormFields));
  const { data, customFields, departmentNames, groupIds } = await buildPersonData(fields, formData);
  if (!data.firstName || !data.lastName) return;

  const deptIds = await resolveDepartmentIds(church.id, departmentNames);
  const pickedGroups = await resolveGroupIds(church.id, groupIds, { onlyOnForms: true });
  const memberId = await nextMemberId(church.id);

  const teen = await db.person.create({
    data: {
      ...(data as Prisma.PersonCreateInput),
      church: { connect: { id: church.id } },
      status: "active",
      memberId,
      ageGroup: "teen",
      ...(Object.keys(customFields).length ? { customFields } : {}),
      ...(deptIds.length
        ? { departments: { connect: deptIds.map((id) => ({ id })) }, department: { connect: { id: deptIds[0] } } }
        : {}),
      ...(pickedGroups.length ? { groups: { connect: pickedGroups.map((id) => ({ id })) } } : {}),
    },
  });
  // Keep the church's face, palm and fingerprint devices in step (never throws).
  await (await import("@/lib/devices/sync")).queueMemberSync(church.id, [teen.id]);
  // Groups that fill themselves from a form answer (e.g. Day Born cell groups).
  await (await import("@/lib/groups/auto-rule")).applyGroupRules(church.id, [teen.id]);

  await (await import("@/lib/notify/push")).pushToTeam(church.id, { kind: "registrations", title: "New teen registered", body: `${data.firstName} ${data.lastName} just filled in your teens form.`, url: "/app/people" });

  redirect(`/teens/${churchSlug}/thank-you`);
}
