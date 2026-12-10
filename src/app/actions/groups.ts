"use server";

import { revalidatePath } from "next/cache";
import { Prisma } from "@prisma/client";
import { requireModule, requireManage } from "@/lib/auth";
import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { RecycleBin } from "@/lib/recycle-bin";
import { DAYS_FULL, DEFAULT_MEETING_REMINDER, renderMeetingReminder, parseSchedule } from "@/lib/groups/meeting-reminder";
import { ownedId } from "@/lib/tenant";
import { isPersonLocked, lockedAddError, lockedAmong, notLockedWhere } from "@/lib/member-lock";
import { LOCKED_ADD } from "@/lib/member-lock-core";
import { parseAutoRule } from "@/lib/groups/auto-rule-core";
import { applyRuleToGroup, ruleQuestions, type RuleQuestion } from "@/lib/groups/auto-rule";

/** Parse the shared group fields (create + edit) from the form. */
function readGroupFields(formData: FormData) {
  // meetingSchedule is a hidden JSON field: [{ day, time }]
  let scheduleRaw: unknown = [];
  try { scheduleRaw = JSON.parse(String(formData.get("meetingSchedule") ?? "[]")); } catch { scheduleRaw = []; }
  const schedule = parseSchedule(scheduleRaw);
  const meetingDays = schedule.map((s) => s.day);

  return {
    name: String(formData.get("name") ?? "").trim(),
    type: String(formData.get("type") ?? "").trim() || "small_group",
    description: String(formData.get("description") ?? "").trim() || null,
    meetingDays,
    meetingSchedule: schedule,
    // Keep the legacy single columns in sync (first entry) for anything still reading them.
    meetingDay: schedule[0]?.day ?? null,
    meetingTime: schedule[0]?.time ?? null,
    location: String(formData.get("location") ?? "").trim() || null,
    leaderId: String(formData.get("leaderId") ?? "").trim() || null,
    onForms: formData.get("onForms") === "on",
    // Fill automatically from a form answer (both parts needed, else filled by hand).
    autoRule: parseAutoRule({ question: String(formData.get("autoRuleQuestion") ?? ""), answer: String(formData.get("autoRuleAnswer") ?? "") }),
    meetingReminderOn: formData.get("meetingReminderOn") === "on" && meetingDays.length > 0,
    meetingReminderAuto: String(formData.get("meetingReminderMode") ?? "auto") !== "manual",
    meetingReminderLeadDays: Math.min(14, Math.max(0, parseInt(String(formData.get("meetingReminderLeadDays") ?? "0"), 10) || 0)),
    meetingReminderHour: Math.min(23, Math.max(0, parseInt(String(formData.get("meetingReminderHour") ?? "8"), 10) || 8)),
    meetingReminderMinute: Math.min(59, Math.max(0, parseInt(String(formData.get("meetingReminderMinute") ?? "0"), 10) || 0)),
    meetingReminderWeekday: (() => { const s = String(formData.get("meetingReminderWeekday") ?? "").trim(); if (s === "") return null; const n = parseInt(s, 10); return Number.isFinite(n) && n >= 0 && n <= 6 ? n : null; })(),
    meetingReminderText: String(formData.get("meetingReminderText") ?? "").trim() || null,
  };
}

export async function createGroup(formData: FormData) {
  const session = await requireManage("groups");
  if (session.isDemo) return;

  const f = readGroupFields(formData);
  f.leaderId = await ownedId("person", f.leaderId, session.churchId);
  if (!f.name) return;
  // A person locked by the plan's member limit can't be made a leader.
  if (await isPersonLocked(session.churchId, f.leaderId)) f.leaderId = null;

  const group = await db.group.create({
    data: { churchId: session.churchId, ...f, meetingSchedule: f.meetingSchedule as unknown as Prisma.InputJsonValue, autoRule: f.autoRule ?? Prisma.DbNull },
  });
  if (f.autoRule) await applyRuleToGroup(session.churchId, group.id);

  await audit(session, "create", "group", `Created group "${f.name}"`, group.id);
  revalidatePath("/app/groups");
}

/** Create several suggested groups at once (anything with the same name is skipped). */
export async function createSuggestedGroups(items: { name: string; type: string }[]) {
  const session = await requireManage("groups");
  if (session.isDemo) return { ok: false as const, error: "Read-only demo." };
  const wanted = items.map((i) => ({ name: String(i.name ?? "").trim().slice(0, 80), type: String(i.type ?? "").trim().slice(0, 40) || "small_group" })).filter((i) => i.name).slice(0, 40);
  if (wanted.length === 0) return { ok: false as const, error: "Choose at least one group." };
  const existing = await db.group.findMany({ where: { churchId: session.churchId }, select: { name: true } });
  const have = new Set(existing.map((g) => g.name.trim().toLowerCase()));
  let created = 0;
  for (const w of wanted) {
    if (have.has(w.name.toLowerCase())) continue;
    have.add(w.name.toLowerCase());
    await db.group.create({ data: { churchId: session.churchId, name: w.name, type: w.type } });
    created++;
  }
  await audit(session, "create", "group", `Created ${created} suggested group${created === 1 ? "" : "s"}`);
  revalidatePath("/app/groups");
  return { ok: true as const, created };
}

export async function updateGroup(formData: FormData) {
  const session = await requireManage("groups");
  if (session.isDemo) return;

  const id = String(formData.get("id"));
  const f = readGroupFields(formData);
  f.leaderId = await ownedId("person", f.leaderId, session.churchId);
  if (!f.name) return;
  // A person locked by the plan's member limit can't become the leader. A leader already in place stays.
  if (f.leaderId && (await isPersonLocked(session.churchId, f.leaderId))) {
    const cur = await db.group.findFirst({ where: { id, churchId: session.churchId }, select: { leaderId: true } });
    if (cur?.leaderId !== f.leaderId) f.leaderId = cur?.leaderId ?? null;
  }

  await db.group.updateMany({
    where: { id, churchId: session.churchId },
    data: { ...f, meetingSchedule: f.meetingSchedule as unknown as Prisma.InputJsonValue, autoRule: f.autoRule ?? Prisma.DbNull },
  });
  if (f.autoRule) await applyRuleToGroup(session.churchId, id);

  await audit(session, "update", "group", `Updated group "${f.name}"`, id);
  revalidatePath("/app/groups");
  revalidatePath(`/app/groups/${id}`);
}

/** Send this group's meeting reminder to its members now (manual). */
export async function sendGroupMeetingReminder(groupId: string) {
  const session = await requireManage("groups");
  if (session.isDemo) return { ok: false as const, error: "Read-only demo." };

  const [group, church] = await Promise.all([
    db.group.findFirst({
      where: { id: groupId, churchId: session.churchId },
      select: {
        name: true, meetingSchedule: true, meetingDay: true, meetingTime: true, meetingReminderText: true,
        // People locked by the plan's member limit are not texted.
        members: { where: { phone: { not: null }, ...(await notLockedWhere(session.churchId)) }, select: { phone: true } },
      },
    }),
    db.church.findUnique({ where: { id: session.churchId }, select: { name: true, timezone: true } }),
  ]);
  if (!group) return { ok: false as const, error: "Group not found." };

  const phones = group.members.map((m) => m.phone!).filter(Boolean);
  if (phones.length === 0) return { ok: false as const, error: "No members with a phone number in this group." };

  // Manual send covers the whole schedule (all meeting days + their times). When a day has its own message, the
  // reminder is about the NEXT meeting only (today counts), with that day's message.
  let schedule = parseSchedule(group.meetingSchedule);
  if (schedule.length === 0 && group.meetingDay) schedule = [{ day: group.meetingDay, time: group.meetingTime }];
  if (schedule.some((s) => s.message)) {
    const { localParts } = await import("@/lib/time/tz");
    const today = localParts(new Date(), church?.timezone ?? "Africa/Accra").weekday;
    for (let i = 0; i < 7; i++) {
      const next = schedule.find((s) => s.day === DAYS_FULL[(today + i) % 7]);
      if (next) { schedule = [next]; break; }
    }
  }
  const message = renderMeetingReminder(schedule[0]?.message ?? group.meetingReminderText ?? DEFAULT_MEETING_REMINDER, {
    church: church?.name ?? "your church", group: group.name, schedule,
  });

  const { sendChurchSms } = await import("@/lib/sms/credits");
  const res = await sendChurchSms(session.churchId, phones, message, { note: `Meeting reminder: ${group.name}` });
  if (!res.ok && res.insufficient) return { ok: false as const, error: `Not enough SMS credits - need ${res.cost}, have ${res.balance}.` };
  if (!res.ok) return { ok: false as const, error: "Couldn't send the reminder." };

  await audit(session, "send", "group", `Sent meeting reminder to ${res.sent} member(s) of "${group.name}"`, groupId);
  revalidatePath("/app/groups");
  return { ok: true as const, sent: res.sent };
}

export async function deleteGroup(formData: FormData) {
  const session = await requireManage("groups");
  if (session.isDemo) return;

  const id = String(formData.get("id"));
  const group = await db.group.findFirst({ where: { id, churchId: session.churchId }, select: { name: true } });

  await RecycleBin.captureGroup(session, id);
  await db.group.deleteMany({
    where: { id, churchId: session.churchId },
  });

  if (group) await audit(session, "delete", "group", `Deleted group "${group.name}"`, id);
  revalidatePath("/app/groups");
}

export async function addGroupMember(formData: FormData) {
  const session = await requireManage("groups");
  if (session.isDemo) return;

  const groupId = String(formData.get("groupId"));
  const personId = String(formData.get("personId"));

  const person = await db.person.findFirst({ where: { id: personId, churchId: session.churchId }, select: { id: true } });
  if (!person) return;
  if (await isPersonLocked(session.churchId, personId)) return;
  await db.group.update({
    where: { id: groupId, churchId: session.churchId },
    data: { members: { connect: { id: personId } } },
  });

  revalidatePath(`/app/groups/${groupId}`);
}

/** Add several people to a group at once (only people of this church are accepted). */
export async function addGroupMembers(groupId: string, personIds: string[]) {
  const session = await requireManage("groups");
  if (session.isDemo) return { ok: false as const, error: "Read-only demo." };
  const group = await db.group.findFirst({ where: { id: groupId, churchId: session.churchId }, select: { id: true, name: true } });
  if (!group) return { ok: false as const, error: "Group not found." };
  const found = await db.person.findMany({ where: { churchId: session.churchId, id: { in: personIds.slice(0, 500) } }, select: { id: true } });
  // People locked by the plan's member limit are skipped.
  const locked = new Set(await lockedAmong(session.churchId, found.map((p) => p.id)));
  const valid = found.filter((p) => !locked.has(p.id));
  if (valid.length === 0) return { ok: false as const, error: locked.size ? LOCKED_ADD : "Pick at least one person." };
  await db.group.update({ where: { id: groupId }, data: { members: { connect: valid.map((p) => ({ id: p.id })) } } });
  await audit(session, "update", "group", `Added ${valid.length} people to "${group.name}"`, groupId);
  revalidatePath(`/app/groups/${groupId}`);
  revalidatePath("/app/groups");
  return { ok: true as const, added: valid.length, skippedLocked: locked.size };
}

export async function removeGroupMember(formData: FormData) {
  const session = await requireManage("groups");
  if (session.isDemo) return;

  const groupId = String(formData.get("groupId"));
  const personId = String(formData.get("personId"));

  await db.group.update({
    where: { id: groupId, churchId: session.churchId },
    data: { members: { disconnect: { id: personId } } },
  });

  revalidatePath(`/app/groups/${groupId}`);
}

/**
 * Set (or clear) a group's leader from the Church Leadership page.
 *
 * Writes the same Group.leaderId the group's own edit form writes, so the two screens can never
 * disagree - assign here and it shows on the group, assign there and it shows here.
 */
export async function setGroupLeader(groupId: string, personId: string | null) {
  const session = await requireManage("groups");
  if (session.isDemo) return { ok: false as const, error: "Read-only demo." };

  const group = await db.group.findFirst({ where: { id: groupId, churchId: session.churchId }, select: { id: true, name: true } });
  if (!group) return { ok: false as const, error: "Group not found." };

  if (personId) {
    const person = await db.person.findFirst({ where: { id: personId, churchId: session.churchId }, select: { id: true, firstName: true, lastName: true } });
    if (!person) return { ok: false as const, error: "Person not found." };
    const lockedMsg = await lockedAddError(session.churchId, [person.id]);
    if (lockedMsg) return { ok: false as const, error: lockedMsg };
    await db.group.update({ where: { id: group.id }, data: { leaderId: person.id, members: { connect: { id: person.id } } } });
    await audit(session, "update", "group", `Made ${person.firstName} ${person.lastName} leader of "${group.name}"`.trim(), group.id);
  } else {
    await db.group.update({ where: { id: group.id }, data: { leaderId: null } });
    await audit(session, "update", "group", `Removed the leader of "${group.name}"`, group.id);
  }

  revalidatePath("/app/leaders");
  revalidatePath("/app/groups");
  revalidatePath(`/app/groups/${group.id}`);
  return { ok: true as const };
}

/** Questions a group can be filled from, with their answers and counts (for the rule pickers). */
export async function getGroupRuleQuestions(): Promise<RuleQuestion[]> {
  const session = await requireManage("groups");
  return ruleQuestions(session.churchId);
}

/**
 * One group per answer, each filling itself (e.g. seven Day Born cell groups).
 * An answer that already has a group with the same rule or the same name is skipped.
 */
export async function createGroupsFromAnswers(input: { question: string; answers: string[]; type: string; nameFormat: string }) {
  const session = await requireManage("groups");
  if (session.isDemo) return { ok: false as const, error: "Read-only demo." };
  const question = String(input.question ?? "").trim().slice(0, 120);
  const answers = [...new Set((input.answers ?? []).map((a) => String(a).trim().slice(0, 120)).filter(Boolean))].slice(0, 40);
  if (!question || answers.length === 0) return { ok: false as const, error: "Pick at least one answer." };
  const type = String(input.type ?? "").trim().slice(0, 40) || "Cell group";
  const format = String(input.nameFormat ?? "").includes("{answer}") ? String(input.nameFormat).trim().slice(0, 80) : "{answer} Cell";

  const existing = await db.group.findMany({ where: { churchId: session.churchId }, select: { name: true, autoRule: true } });
  const names = new Set(existing.map((g) => g.name.trim().toLowerCase()));
  const rules = new Set(existing.map((g) => parseAutoRule(g.autoRule)).filter(Boolean).map((r) => `${r!.question}|${r!.answer}`.toLowerCase()));

  let created = 0, filled = 0, skipped = 0;
  for (const answer of answers) {
    const name = format.replace(/\{answer\}/g, answer).slice(0, 80);
    if (names.has(name.toLowerCase()) || rules.has(`${question}|${answer}`.toLowerCase())) { skipped++; continue; }
    names.add(name.toLowerCase());
    const g = await db.group.create({
      data: { churchId: session.churchId, name, type, autoRule: { question, answer } as Prisma.InputJsonValue },
    });
    filled += await applyRuleToGroup(session.churchId, g.id);
    created++;
  }
  await audit(session, "create", "group", `Created ${created} group${created === 1 ? "" : "s"} from "${question}"`);
  revalidatePath("/app/groups");
  return { ok: true as const, created, filled, skipped };
}
