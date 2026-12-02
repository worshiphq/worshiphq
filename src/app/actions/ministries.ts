"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { getSession } from "@/lib/auth";
import { canManage, hasSection } from "@/lib/permissions";
import { planHasFeature } from "@/lib/plan-gate";
import { getChurchPlan, churchHasFeature } from "@/lib/plan-gate-server";
import { getPlatformConfig } from "@/lib/data/platform-config";
import { audit } from "@/lib/audit";
import { nextMemberId, churchInitials } from "@/lib/members/helpers";
import { memberLimitError, memberRoom } from "@/lib/member-limit";
import { normalisePhone } from "@/lib/phone";
import { readTable } from "@/lib/import/read-table";
import { parseDateLoose, splitFullName } from "@/lib/import/smart";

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

export type MinistryImportResult = { ok: true; imported: number; skipped: number; total: number; sample: string[] } | { ok: false; error: string };

/** Work out which column is the name, phone and date of birth, from the headings. Falls back to position (name, phone, dob). */
function mapColumns(headers: string[]): { name: number; first: number; last: number; phone: number; dob: number } {
  const col = { name: -1, first: -1, last: -1, phone: -1, dob: -1 };
  headers.forEach((h, i) => {
    const t = h.toLowerCase();
    if (col.first < 0 && /first/.test(t)) col.first = i;
    else if (col.last < 0 && /last|surname|family/.test(t)) col.last = i;
    else if (col.phone < 0 && /phone|mobile|tel|contact|number|msisdn/.test(t)) col.phone = i;
    else if (col.dob < 0 && /d\.?o\.?b|birth|born/.test(t)) col.dob = i;
    else if (col.name < 0 && /name|member|full/.test(t)) col.name = i;
  });
  // Nothing recognised: assume the order the owner described - name, phone, date of birth.
  if (col.name < 0 && col.first < 0 && col.phone < 0 && col.dob < 0) { col.name = 0; col.phone = 1; col.dob = 2; }
  return col;
}

/**
 * Import ministry members from an Excel (.xlsx) or CSV file: name, phone and date of birth. Dates like 20/12/2000 are
 * read day-first. Everyone imported is added to the church records, tagged ministry-only, and linked to this ministry.
 */
export async function importMinistryMembers(formData: FormData): Promise<MinistryImportResult> {
  const a = await actor();
  if ("error" in a) return { ok: false, error: a.error! };
  const s = a.session;
  const ministryId = str(formData.get("ministryId"), 40);
  const m = await db.ministry.findFirst({ where: { id: ministryId, churchId: s.churchId }, select: { id: true } });
  if (!m) return { ok: false, error: "That ministry was not found." };

  const table = await readTable(formData.get("file") as File);
  if ("error" in table) return { ok: false, error: table.error };
  if (table.rows.length === 0) return { ok: false, error: "No rows to import under the headings." };
  const col = mapColumns(table.headers);

  const church = await db.church.findUnique({ where: { id: s.churchId }, select: { name: true, memberPrefix: true, memberSeq: true } });
  const prefix = church?.memberPrefix || churchInitials(church?.name ?? "Church");
  let seq = church?.memberSeq ?? 0;
  let room = (await memberRoom(s.churchId)).left;

  let imported = 0, skipped = 0;
  const sample: string[] = [];
  for (const row of table.rows.slice(0, 5000)) {
    const cell = (i: number) => (i >= 0 ? (row[i] ?? "").trim() : "");
    let firstName = "", lastName = "";
    if (col.first >= 0 || col.last >= 0) { firstName = cell(col.first); lastName = cell(col.last); }
    if (!firstName && col.name >= 0) { const n = splitFullName(cell(col.name)); firstName = n.firstName; lastName = n.lastName; }
    if (!firstName) { skipped++; continue; }
    if (room <= 0) { skipped++; continue; }

    const phoneRaw = cell(col.phone);
    const phone = phoneRaw ? (normalisePhone(phoneRaw) || phoneRaw.slice(0, 30)) : null;
    const dob = parseDateLoose(cell(col.dob));
    const birthday = dob ? `${String(dob.getUTCMonth() + 1).padStart(2, "0")}-${String(dob.getUTCDate()).padStart(2, "0")}` : null;

    seq++;
    const memberId = `${prefix}-${String(seq).padStart(4, "0")}`;
    try {
      const person = await db.person.create({ data: { churchId: s.churchId, memberId, firstName, lastName: lastName || firstName, phone, status: "active", dateOfBirth: dob, birthday } });
      await db.ministryMember.create({ data: { churchId: s.churchId, ministryId: m.id, personId: person.id, ministryOnly: true } });
      imported++;
      room--;
      if (sample.length < 5) sample.push(`${firstName} ${lastName}`.trim());
    } catch {
      seq--;
      skipped++;
    }
  }
  if (imported > 0) {
    await db.church.update({ where: { id: s.churchId }, data: { memberSeq: seq, memberPrefix: prefix } });
    await audit(s, "create", "ministry", `Imported ${imported} member${imported === 1 ? "" : "s"} into a ministry from a file`, m.id);
    revalidatePath("/app/ministries");
  }
  return { ok: true, imported, skipped, total: table.rows.length, sample };
}

export type MinistrySmsResult = { ok: true; sent: number; recipients: number; noPhone: number; cost: number; balance: number } | { ok: false; error: string };

/** Bulk SMS to a ministry's members (the church's own members, its own credits). */
export async function sendMinistrySms(ministryId: string, message: string): Promise<MinistrySmsResult> {
  const a = await actor();
  if ("error" in a) return { ok: false, error: a.error! };
  const s = a.session;
  const m = await db.ministry.findFirst({ where: { id: str(ministryId, 40), churchId: s.churchId }, select: { id: true, name: true, church: { select: { name: true } } } });
  if (!m) return { ok: false, error: "That ministry was not found." };
  let text = String(message ?? "").trim();
  if (!text) return { ok: false, error: "Type a message first." };
  if (text.length > 800) return { ok: false, error: "That message is too long." };
  if (!(await churchHasFeature(s.churchId, "sms"))) return { ok: false, error: "SMS is part of a higher plan." };

  // The same personalisation as the main broadcast: {church} is the church name; {name} is each member's own name.
  text = text.replace(/\{church\}/g, m.church?.name ?? "our church");

  const links = await db.ministryMember.findMany({ where: { churchId: s.churchId, ministryId: m.id }, select: { person: { select: { firstName: true, lastName: true, phone: true } } } });
  const byPhone = new Map<string, string>();
  for (const l of links) {
    const phone = l.person.phone?.trim();
    if (!phone || phone.length < 7 || byPhone.has(phone)) continue;
    byPhone.set(phone, `${l.person.firstName} ${l.person.lastName}`.trim());
  }
  const phones = [...byPhone.keys()];
  const names = [...byPhone.values()];
  const noPhone = links.length - phones.length;
  if (phones.length === 0) return { ok: false, error: "None of this ministry's members have a phone number saved." };

  const personalise = text.includes("{name}");
  const { sendChurchSms } = await import("@/lib/sms/credits");
  const res = await sendChurchSms(s.churchId, phones, text, {
    note: `Ministry: ${m.name}`,
    ...(personalise ? { textFor: (i: number) => text.replace(/\{name\}/g, names[i] || "there") } : {}),
  });
  await audit(s, "create", "ministry", `Sent an SMS to ${phones.length} ministry member${phones.length === 1 ? "" : "s"}`, m.id);
  if (!res.ok) {
    if (res.insufficient) return { ok: false, error: `Not enough SMS credits to text ${phones.length} ${phones.length === 1 ? "person" : "people"}. You have ${res.balance}.` };
    return { ok: false, error: "The text could not be sent. Please try again." };
  }
  return { ok: true, sent: res.sent, recipients: phones.length, noPhone, cost: res.cost, balance: res.balance };
}
