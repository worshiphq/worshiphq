"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { requireSession, assertCanWrite } from "@/lib/auth";
import { sendChurchSms } from "@/lib/sms/credits";
import { audit } from "@/lib/audit";
import type { Channel } from "@prisma/client";

interface Recipient {
  id: string | null;
  name: string;
  firstName: string;
  /** Rev., Elder, Deaconess… from the profile (visitors have none). */
  title?: string | null;
  contact: string;
}

/** Adults (ageGroup null/adult, matching the rest of the app's "adult" filter)
 *  who have no Ghana Card / National ID on file - useful for a data-completeness
 *  drive campaign. */
const MISSING_NATIONAL_ID_ADULTS = {
  AND: [
    { OR: [{ ageGroup: null }, { ageGroup: "adult" }] },
    { OR: [{ nationalId: null }, { nationalId: "" }] },
  ],
};


/** Who a broadcast goes to, by target. Shared by the send and by the cost preview, so both always count the same people. */
async function resolveBroadcastRecipients(churchId: string, target: string, contacts: string, channel: Channel) {
  // ── Resolve recipients by target ──
  // target: "all" | "active" | "visitor" | "leaders" | "group-leaders" |
  //         "missing-national-id" | "dept:<id>" | "custom"
  let recipientObjs: Recipient[] = [];
  let segmentLabel = "All members";
  let groupLabel: string | null = null;

  const pick = (
    people: { id: string; firstName: string; lastName: string; phone: string | null; email: string | null; title?: string | null }[],
  ): Recipient[] =>
    people
      .map((p) => ({
        id: p.id,
        name: `${p.firstName} ${p.lastName}`.trim(),
        firstName: p.firstName,
        title: p.title ?? null,
        contact: channel === "Email" ? p.email : p.phone,
      }))
      .filter((r): r is { id: string; name: string; firstName: string; title: string | null; contact: string } => !!r.contact);

  const PERSON_SELECT = { id: true, firstName: true, lastName: true, phone: true, email: true, title: true } as const;
  const VISITOR_SELECT = { id: true, firstName: true, lastName: true, phone: true, email: true } as const;

  if (target === "custom") {
    // Free-typed numbers/emails, separated by comma / space / newline.
    recipientObjs = contacts
      .split(/[\s,;]+/)
      .map((s) => s.trim())
      .filter(Boolean)
      .map((contact) => ({ id: null, name: "", firstName: "", contact }));
    segmentLabel = `${recipientObjs.length} custom recipient(s)`;
  } else if (target === "leaders") {
    // Church leadership team: anyone with a leadership title.
    const people = await db.person.findMany({
      where: { churchId: churchId, leaderTitle: { not: null } },
      select: PERSON_SELECT,
    });
    recipientObjs = pick(people);
    segmentLabel = "Church leaders";
  } else if (target === "group-leaders") {
    // The leader of every group/ministry (deduped - one person may lead several).
    const groups = await db.group.findMany({
      where: { churchId: churchId, leaderId: { not: null } },
      select: { leader: { select: PERSON_SELECT } },
    });
    const seen = new Set<string>();
    const leaders = groups
      .map((g) => g.leader)
      .filter((l): l is NonNullable<typeof l> => {
        if (!l || seen.has(l.id)) return false;
        seen.add(l.id);
        return true;
      });
    recipientObjs = pick(leaders);
    segmentLabel = "Group / ministry leaders";
  } else if (target === "missing-national-id") {
    // Adults with no Ghana Card on file - a data-completeness drive.
    const people = await db.person.findMany({
      where: { churchId: churchId, ...MISSING_NATIONAL_ID_ADULTS },
      select: PERSON_SELECT,
    });
    recipientObjs = pick(people);
    segmentLabel = "Adults missing Ghana Card";
  } else if (target === "visitor" || target === "visitor-30") {
    // Visitors live in two places: the Visitors list (its own records) and anyone in People marked "visitor".
    // Both are texted, each number once. A visitor who has since become an active member is left out.
    const since = target === "visitor-30" ? new Date(Date.now() - 30 * 86400000) : null;
    const [listed, people] = await Promise.all([
      db.visitor.findMany({
        where: {
          churchId: churchId,
          AND: [
            { OR: [{ personId: null }, { person: { status: "visitor" } }] },
            ...(since ? [{ OR: [{ visitDate: { gte: since } }, { lastVisit: { gte: since } }] }] : []),
          ],
        },
        select: VISITOR_SELECT,
      }),
      since ? Promise.resolve([]) : db.person.findMany({ where: { churchId: churchId, status: "visitor" }, select: PERSON_SELECT }),
    ]);
    const seen = new Set<string>();
    recipientObjs = [...pick(people), ...pick(listed).map((r) => ({ ...r, id: null }))].filter((r) => {
      const key = r.contact.replace(/\D/g, "").slice(-9) || r.contact.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    segmentLabel = since ? "Visitors (last 30 days)" : "Visitors";
  } else {
    const where: { churchId: string; status?: "active" | "visitor"; departments?: { some: { id: string } }; groups?: { some: { id: string } } } = {
      churchId: churchId,
    };
    if (target === "active") { where.status = "active"; segmentLabel = "Active members"; }
    else if (target.startsWith("dept:")) {
      const id = target.slice(5);
      where.departments = { some: { id } };
      const dept = await db.department.findFirst({ where: { id, churchId: churchId }, select: { name: true } });
      segmentLabel = dept ? `${dept.name} department` : "Department";
    } else if (target.startsWith("group:")) {
      const id = target.slice(6);
      where.groups = { some: { id } };
      const group = await db.group.findFirst({ where: { id, churchId: churchId }, select: { name: true } });
      segmentLabel = group ? `${group.name} group` : "Group";
      // One sender ID for the whole church, so a group's message says which group is calling.
      if (group) groupLabel = group.name;
    }
    const people = await db.person.findMany({ where, select: PERSON_SELECT });
    recipientObjs = pick(people);
  }

  // People locked by the plan's member limit are never messaged. Typed-in numbers and the Visitors list stay.
  const { dropLocked } = await import("@/lib/member-lock");
  recipientObjs = await dropLocked(churchId, recipientObjs, (r) => r.id);

  return { recipientObjs, segmentLabel, groupLabel };
}

/**
 * What an SMS broadcast will cost before it is sent: how many people, how many of them have numbers outside Ghana,
 * and the credits in total. A Ghana church pays the international price for numbers outside Ghana, so it sees that
 * count here instead of being surprised by the balance afterwards.
 */
export async function previewBroadcastCost(input: { target: string; contacts?: string; message: string }) {
  const session = await requireSession();
  const { recipientObjs, groupLabel } = await resolveBroadcastRecipients(session.churchId, String(input.target || "all"), String(input.contacts ?? ""), "SMS");
  const { segmentsFor } = await import("@/config/sms");
  const { chargeRuleForChurch } = await import("@/lib/sms/intl");
  const { currentNameLine } = await import("@/lib/sms/message-name");
  const { normalisePhone } = await import("@/lib/phone");
  const { isGhanaNumber } = await import("@/lib/sms/routing");
  const church = await db.church.findUnique({ where: { id: session.churchId }, select: { name: true, smsPrefix: true, smsCredits: true, smsSenderIdStatus: true } });
  const body = groupLabel ? `${groupLabel}: ${input.message}` : input.message;
  // Same estimate the send uses: the name line counts unless the church has its own sender name.
  const { senderIdInUse } = await import("@/lib/billing/sender-addon");
  const ownName = church?.smsSenderIdStatus === "approved" && (await senderIdInUse(session.churchId).catch(() => true));
  const nameLine = ownName ? null : currentNameLine(church?.smsPrefix, church?.name ?? "WorshipHQ");
  const segments = segmentsFor(nameLine ? `${nameLine}\n${body}` : body);
  const rule = await chargeRuleForChurch(session.churchId);
  let credits = 0;
  let foreign = 0;
  for (const r of recipientObjs) {
    const n = normalisePhone(r.contact);
    const valid = n.length >= 11;
    if (valid && rule.ghanaChurch && !isGhanaNumber(n)) foreign++;
    credits += segments * (valid ? rule.perSegment(n) : 1);
  }
  return {
    people: recipientObjs.length,
    foreign,
    foreignPerSegment: rule.ghanaChurch ? rule.foreignPerSegment : 1,
    segments,
    credits,
    balance: church?.smsCredits ?? 0,
  };
}

/** Send (or stub-send) a broadcast and log it as a campaign. */
export async function sendBroadcast(formData: FormData) {
  const session = await requireSession();
  assertCanWrite(session, "communications");

  const name = String(formData.get("name") ?? "Broadcast").trim() || "Broadcast";
  const channel = (String(formData.get("channel") ?? "SMS") as Channel) || "SMS";
  const message = String(formData.get("message") ?? "").trim();
  if (!message) return;

  // ── Resolve recipients by target ──
  // target: "all" | "active" | "visitor" | "leaders" | "group-leaders" |
  //         "missing-national-id" | "dept:<id>" | "custom"
  const target = String(formData.get("target") ?? "all");

  // Email broadcasts are for churches outside Ghana; Ghana churches text. Checked here, not only in the screen.
  const churchInfo = await db.church.findUnique({ where: { id: session.churchId }, select: { name: true, country: true } });
  if (channel === "Email") {
    const { isGhana } = await import("@/lib/billing/local-price");
    if (isGhana(churchInfo?.country)) return;
  }

  const { recipientObjs, segmentLabel, groupLabel } = await resolveBroadcastRecipients(
    session.churchId, target, String(formData.get("contacts") ?? ""), channel,
  );

  const recipients = recipientObjs.map((r) => r.contact);
  let sent = recipients.length;
  // Per-recipient outcome for the history - defaults to "all succeeded"
  // (email / stub mode has no finer granularity than the whole-batch result).
  let statusByIndex: boolean[] = recipients.map(() => true);
  // {name} means each recipient gets their own text. SMS still goes out as ONE send (a few at a time), so a
  // whole church is texted well inside the time a request is allowed.
  const outMessage = groupLabel && channel === "SMS" ? `${groupLabel}: ${message}` : message;
  const { hasNameTag, fillNameTags } = await import("@/lib/sms/personalise");
  // {name}/{first_name} = first name (the default), {full_name} = full name.
  const personalize = hasNameTag(outMessage);
  const renderFor = (r: { firstName: string; name: string; title?: string | null }) => fillNameTags(outMessage, { firstName: r.firstName, fullName: r.name, title: r.title });

  // The history row is written BEFORE sending, so even a send that is cut off part way still shows up.
  const comm = await db.communication.create({
    data: { churchId: session.churchId, name, channel, body: message, segment: segmentLabel, sent: 0, delivered: 0, status: "sending" },
  });
  if (recipientObjs.length) {
    await db.communicationRecipient.createMany({
      data: recipientObjs.map((r) => ({ communicationId: comm.id, personId: r.id, name: r.name || null, contact: r.contact, status: "pending" })),
    });
  }

  let outOfCredits = false;
  let emailLimited = false;
  if (recipients.length) {
    if (channel === "Email") {
      // One email per person, never one email with everyone in "To" (that would show every member's address to all).
      // A few at a time so a big church stays inside the email provider's rate limit. Replies go to whoever sent it.
      const me = await db.user.findUnique({ where: { id: session.userId }, select: { email: true } });
      const churchName = churchInfo?.name ?? "Your church";
      // Inside the daily email limits, and on record like every other send (see member-email.ts).
      const { sendMemberEmails } = await import("@/lib/sms/member-email");
      const out = await sendMemberEmails({
        churchId: session.churchId, churchName, label: name,
        items: recipientObjs.map((r) => ({ to: r.contact, subject: `${name} · ${churchName}`, text: personalize ? renderFor(r) : outMessage, ...(me?.email ? { replyTo: me.email } : {}) })),
      });
      statusByIndex = out.ok;
      sent = out.sent;
      emailLimited = out.limited;
    } else {
      // SMS is billed against the church's prepaid credits.
      const result = await sendChurchSms(session.churchId, recipients, outMessage, {
        note: name,
        communicationId: comm.id,
        ...(personalize ? { textFor: (i: number) => renderFor(recipientObjs[i] ?? { firstName: "", name: "" }) } : {}),
      });
      outOfCredits = !!result.insufficient && result.sent === 0;
      sent = result.sent;
      statusByIndex = result.results ? result.results.map((r) => r.ok) : recipients.map(() => result.ok);
    }
  }

  await db.communication.update({ where: { id: comm.id }, data: { sent, delivered: sent, status: outOfCredits ? "failed" : "sent" } });
  const failedContacts = [...new Set(recipientObjs.filter((_, i) => !statusByIndex[i]).map((r) => r.contact))];
  await db.communicationRecipient.updateMany({ where: { communicationId: comm.id, contact: { notIn: failedContacts } }, data: { status: "sent" } });
  if (failedContacts.length) await db.communicationRecipient.updateMany({ where: { communicationId: comm.id, contact: { in: failedContacts } }, data: { status: "failed" } });
  if (channel === "SMS") {
    const { syncCampaign } = await import("@/lib/sms/delivery");
    await syncCampaign(comm.id).catch(() => {});
  }
  if (outOfCredits) {
    revalidatePath("/app/communications");
    redirect("/app/communications?error=credits");
  }
  if (emailLimited) {
    revalidatePath("/app/communications");
    redirect(`/app/communications?error=emaillimit&sent=${sent}`);
  }

  await audit(session, "send", "broadcast", `Sent "${name}" to ${sent} recipient(s)`);
  revalidatePath("/app/communications");
  revalidatePath("/app");
}

/** Full per-recipient send audit for one campaign (who it went to, and whether
 *  each one actually went through). Scoped to the caller's own church. */
export async function getCampaignRecipients(communicationId: string) {
  const session = await requireSession();
  const comm = await db.communication.findFirst({
    where: { id: communicationId, churchId: session.churchId },
    select: { id: true },
  });
  if (!comm) return [];

  const rows = await db.communicationRecipient.findMany({
    where: { communicationId },
    orderBy: { createdAt: "asc" },
    select: { name: true, contact: true, status: true },
  });
  return rows;
}

/** Send an SMS to a single member from their profile. Billed to credits. */
export async function sendSmsToPerson(formData: FormData) {
  const session = await requireSession();
  assertCanWrite(session, "communications");

  const personId = String(formData.get("personId") ?? "");
  const message = String(formData.get("message") ?? "").trim();
  if (!personId || !message) return;

  const person = await db.person.findFirst({
    where: { id: personId, churchId: session.churchId },
    select: { phone: true, firstName: true },
  });
  if (!person?.phone) {
    redirect("/app/people?sms=nophone");
  }
  const { isPersonLocked } = await import("@/lib/member-lock");
  if (await isPersonLocked(session.churchId, personId)) {
    redirect("/app/people?sms=locked");
  }

  const result = await sendChurchSms(session.churchId, person.phone, message, { note: `Direct: ${person.firstName}` });
  if (result.insufficient) {
    redirect("/app/people?sms=credits");
  }

  await db.communication.create({
    data: {
      churchId: session.churchId,
      name: `Direct SMS to ${person.firstName}`,
      channel: "SMS",
      body: message,
      segment: "Individual",
      sent: result.sent,
      delivered: result.sent,
      status: "sent",
    },
  });

  revalidatePath("/app/people");
}
