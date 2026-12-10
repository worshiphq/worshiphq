"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { moveToBin } from "@/lib/recycle-bin";
import { requireSession, assertCanWrite, assertCanDelete, assertPlanFeature } from "@/lib/auth";
import { TRIGGER_CATALOG, DEFAULT_TEMPLATES, runSingleAutomation } from "@/lib/automations/run";
import { audit } from "@/lib/audit";
import { absentMembers } from "@/lib/automations/absence";
import type { Channel } from "@prisma/client";

export async function toggleAutomation(id: string, active: boolean) {
  const session = await requireSession();
  assertCanWrite(session, "reminders");
  // Automations are their own (Pro) feature; the page they live on is Starter's.
  assertPlanFeature(session, "automations");
  await db.automation.updateMany({ where: { id, churchId: session.churchId }, data: { active } });
  revalidatePath("/app/reminders");
}

export async function createAutomation(formData: FormData) {
  const session = await requireSession();
  assertCanWrite(session, "reminders");
  // Automations are their own (Pro) feature; the page they live on is Starter's.
  assertPlanFeature(session, "automations");

  const trigger = String(formData.get("trigger") ?? "birthday");
  const channel = (String(formData.get("channel") ?? "SMS") as Channel) || "SMS";

  if (trigger === "custom") {
    const customName = String(formData.get("customName") ?? "").trim() || "Custom reminder";
    const dateStr = String(formData.get("customDate") ?? "");
    const customDate = dateStr ? new Date(dateStr) : null;
    const customRecurrence = String(formData.get("customRecurrence") ?? "once");
    const audience = String(formData.get("audience") ?? "all");
    const messageTemplate = String(formData.get("messageTemplate") ?? "").trim() || null;

    await db.automation.create({
      data: {
        churchId: session.churchId,
        name: customName,
        description: `Custom reminder${customRecurrence !== "once" ? ` (${customRecurrence})` : ""}`,
        trigger: "custom",
        channel,
        active: true,
        messageTemplate,
        customDate,
        customRecurrence,
        audience,
      },
    });
  } else {
    const def = TRIGGER_CATALOG[trigger] ?? TRIGGER_CATALOG.birthday;
    const name = String(formData.get("name") ?? "").trim() || def.name;
    const messageTemplate = DEFAULT_TEMPLATES[trigger] ?? null;

    const delayDaysRaw = String(formData.get("delayDays") ?? "").trim();
    const sendHourRaw = String(formData.get("sendHour") ?? "").trim();

    await db.automation.create({
      data: {
        churchId: session.churchId,
        name,
        description: def.description,
        trigger,
        channel,
        active: true,
        messageTemplate,
        ...(trigger === "visitor_followup"
          ? {
              delayDays: delayDaysRaw ? Math.min(30, Math.max(0, parseInt(delayDaysRaw, 10) || 3)) : 3,
              sendHour: sendHourRaw ? Math.min(23, Math.max(0, parseInt(sendHourRaw, 10))) : null,
            }
          : {}),
      },
    });
  }
  revalidatePath("/app/reminders");
}

/** Save the visitor_followup automation's own schedule (delay + optional local
 *  send hour) alongside its message, in one go. */
export async function updateAutomationSettings(
  id: string,
  opts: { messageTemplate: string; delayDays: number; sendHour: number | null },
) {
  const session = await requireSession();
  assertCanWrite(session, "reminders");
  // Automations are their own (Pro) feature; the page they live on is Starter's.
  assertPlanFeature(session, "automations");
  const trimmed = opts.messageTemplate.trim();
  if (!trimmed) return { ok: false, error: "Template cannot be empty." };

  await db.automation.updateMany({
    where: { id, churchId: session.churchId },
    data: {
      messageTemplate: trimmed,
      delayDays: Math.min(30, Math.max(0, opts.delayDays || 0)),
      sendHour: opts.sendHour == null ? null : Math.min(23, Math.max(0, opts.sendHour)),
    },
  });
  revalidatePath("/app/reminders");
  return { ok: true };
}

export async function deleteAutomation(id: string) {
  const session = await requireSession();
  assertCanDelete(session);
  await moveToBin(session, "automation", "Automation", id);
  await db.automation.deleteMany({ where: { id, churchId: session.churchId } });
  revalidatePath("/app/reminders");
}

export async function updateAutomationTemplate(id: string, template: string) {
  const session = await requireSession();
  assertCanWrite(session, "reminders");
  // Automations are their own (Pro) feature; the page they live on is Starter's.
  assertPlanFeature(session, "automations");
  const trimmed = template.trim();
  if (!trimmed) return { ok: false, error: "Template cannot be empty." };
  await db.automation.updateMany({
    where: { id, churchId: session.churchId },
    data: { messageTemplate: trimmed },
  });
  revalidatePath("/app/reminders");
  return { ok: true };
}

export async function runAutomationNow(id: string) {
  const session = await requireSession();
  assertCanWrite(session, "reminders");
  // Automations are their own (Pro) feature; the page they live on is Starter's.
  assertPlanFeature(session, "automations");
  const result = await runSingleAutomation(id, session.churchId);
  revalidatePath("/app/reminders");
  return result;
}

/** Save the built-in birthday automation settings (toggles, send hour, tz, digest day). */
export async function saveBirthdaySettings(formData: FormData) {
  const session = await requireSession();
  // The Birthdays screen's own permission. Birthday texts need SMS: Starter and up, or a Free church in its free
  // SMS trial. (This used to need "reminders", a Starter feature, so a Free church in the trial could not save.)
  assertCanWrite(session, "birthdays");
  if (session.isDemo) return { ok: false as const, error: "Read-only demo." };
  if (!session.impersonating && session.planLocked?.includes("sms")) return { ok: false as const, error: "Birthday texts come with the Starter plan or the free SMS trial." };

  const hour = Math.min(23, Math.max(0, parseInt(String(formData.get("sendHour") ?? "8"), 10) || 8));
  const digestDay = Math.min(6, Math.max(0, parseInt(String(formData.get("digestDay") ?? "1"), 10) || 0));
  const tz = String(formData.get("timezone") ?? "").trim() || "Africa/Accra";

  await db.church.update({
    where: { id: session.churchId },
    data: {
      timezone: tz,
      birthdaySendHour: hour,
      birthdayWishOn: String(formData.get("wishOn") ?? "") === "on",
      anniversaryWishOn: String(formData.get("anniversaryOn") ?? "") === "on",
      birthdayAdminAlertOn: String(formData.get("adminAlertOn") ?? "") === "on",
      birthdayDigestOn: String(formData.get("digestOn") ?? "") === "on",
      birthdayDigestDay: digestDay,
    },
  });

  await audit(session, "update", "settings", "Updated birthday automation settings");
  revalidatePath("/app/birthdays");
  return { ok: true as const };
}

/** Save the "we have not seen you in a while" settings. */
export async function saveAbsenceSettings(input: {
  on: boolean; weeks: number; textMember: boolean; alertAdmins: boolean;
  maxTexts: number; repeatWeeks: number; createFollowUp: boolean; notifyUserIds: string[];
  /** People who are already away when this is switched on: look after them too, or leave them alone and only catch new absences. */
  existing?: "include" | "skip";
}) {
  const session = await requireSession();
  assertCanWrite(session, "reminders");
  if (session.isDemo) return { ok: false as const, error: "Read-only demo." };
  const weeks = Math.min(52, Math.max(1, Math.trunc(input.weeks) || 3));
  const maxTexts = Math.min(5, Math.max(1, Math.trunc(input.maxTexts) || 1));
  const repeatWeeks = Math.min(12, Math.max(1, Math.trunc(input.repeatWeeks) || 2));
  // Only people who belong to this church can be chosen.
  const users = input.notifyUserIds.length
    ? await db.user.findMany({ where: { churchId: session.churchId, id: { in: input.notifyUserIds } }, select: { id: true } })
    : [];
  await db.church.update({
    where: { id: session.churchId },
    data: {
      absenceOn: !!input.on, absenceWeeks: weeks, absenceTextMember: !!input.textMember, absenceAlertAdmins: !!input.alertAdmins,
      absenceMaxTexts: maxTexts, absenceRepeatWeeks: repeatWeeks, absenceCreateFollowUp: !!input.createFollowUp,
      absenceNotifyUserIds: users.map((u) => u.id),
    },
  });
  // "Skip": mark everyone already away as dealt with, so only people who start missing from now on are looked after.
  let skipped = 0;
  if (input.on && input.existing === "skip") {
    const church = await db.church.findUnique({ where: { id: session.churchId }, select: { timezone: true } });
    const away = await absentMembers(session.churchId, weeks, church?.timezone ?? "Africa/Accra");
    if (away.length) {
      const now = new Date();
      await db.person.updateMany({ where: { id: { in: away.map((m) => m.id) } }, data: { lapsedAlertedAt: now, lapsedSmsSentAt: now, lapsedSmsCount: maxTexts } });
      skipped = away.length;
    }
  }
  await audit(session, "update", "settings", input.on ? `Switched on "not seen in a while" after ${weeks} week(s)${input.existing === "skip" ? `, leaving the ${skipped} already away alone` : input.existing === "include" ? ", including people already away" : ""}` : 'Switched off "not seen in a while"');
  revalidatePath("/app/reminders");
  return { ok: true as const, skipped };
}

/** How many members are already away for this many weeks (so the choice can show real numbers). */
export async function previewAbsence(weeks: number) {
  const session = await requireSession();
  const church = await db.church.findUnique({ where: { id: session.churchId }, select: { timezone: true } });
  const away = await absentMembers(session.churchId, Math.min(52, Math.max(1, Math.trunc(weeks) || 3)), church?.timezone ?? "Africa/Accra");
  return { total: away.length, long: away.filter((m) => m.stale).length, withPhone: away.filter((m) => !m.stale && m.phone).length };
}

/**
 * Max: who would be moved to inactive right now if this were on at this threshold. Writes nothing, so a
 * church can see the effect before it switches the feature on (turning it on moves everyone already away).
 */
export async function previewAutoInactive(weeks: number) {
  const session = await requireSession();
  assertPlanFeature(session, "auto-inactive");
  const { planAutoInactive } = await import("@/lib/automations/auto-inactive");
  const church = await db.church.findUnique({ where: { id: session.churchId }, select: { timezone: true } });
  const plan = await planAutoInactive(session.churchId, weeks, church?.timezone ?? "Africa/Accra");
  return {
    ok: plan.ok,
    reason: plan.ok ? null : plan.reason,
    total: plan.members.length,
    names: plan.members.slice(0, 6).map((m) => m.name),
  };
}

export async function saveAutoInactiveSettings(input: { on: boolean; weeks: number }) {
  const session = await requireSession();
  // It changes members' status, so it is a People permission, not a Reminders one.
  assertCanWrite(session, "people");
  assertPlanFeature(session, "auto-inactive");
  const { clampWeeks } = await import("@/lib/automations/auto-inactive");
  await db.church.update({
    where: { id: session.churchId },
    data: { autoInactiveOn: !!input.on, autoInactiveWeeks: clampWeeks(input.weeks) },
  });
  revalidatePath("/app/reminders");
  return { ok: true as const };
}

/** Email the full list of members who are away right now to the person asking (and anyone they add). */
export async function emailAwayList(input: { userIds?: string[] } = {}) {
  const session = await requireSession();
  if (session.isDemo) return { ok: false as const, error: "Read-only demo." };
  const church = await db.church.findUnique({ where: { id: session.churchId }, select: { name: true, timezone: true, absenceWeeks: true } });
  const ids = [...new Set([session.userId, ...(input.userIds ?? [])])].filter(Boolean).slice(0, 10) as string[];
  const users = await db.user.findMany({ where: { churchId: session.churchId, id: { in: ids } }, select: { email: true } });
  const to = users.map((u) => u.email).filter((e) => e && !e.endsWith("@invite.worshiphq.app"));
  if (to.length === 0) return { ok: false as const, error: "There is no email address on your account." };
  const weeks = church?.absenceWeeks ?? 3;
  const away = await absentMembers(session.churchId, weeks, church?.timezone ?? "Africa/Accra");
  const { getChurchLabels } = await import("@/lib/church-labels");
  const word = (await getChurchLabels(session.churchId)).away ?? "Away";
  const { awayListHtml } = await import("@/lib/automations/away-list");
  const { sendEmail } = await import("@/lib/integrations/email");
  const r = await sendEmail({
    to, subject: `${word}: ${away.length} member${away.length === 1 ? "" : "s"} not seen for ${weeks}+ weeks - ${church?.name ?? ""}`,
    html: awayListHtml(church?.name ?? "", word, weeks, away), log: { churchId: session.churchId, name: `${word} list`, segment: "admin-alert" },
  });
  if (!r.ok) return { ok: false as const, error: "The email could not be sent. Please try again." };
  await audit(session, "send", "people", `Emailed the list of ${away.length} member(s) not seen for ${weeks}+ weeks`);
  return { ok: true as const, count: away.length, sentTo: to.length };
}
