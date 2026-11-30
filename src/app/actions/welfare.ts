"use server";

import { revalidatePath } from "next/cache";
import { requireModule, requireManage } from "@/lib/auth";
import { db } from "@/lib/db";
import { moveToBin } from "@/lib/recycle-bin";
import { audit } from "@/lib/audit";

const MONTHS = ["January","February","March","April","May","June","July","August","September","October","November","December"];

import { resolveDues, defaultDuesReceipt, defaultDuesReminder, WELFARE, type Dues } from "@/lib/dues";

/** The dues a form is about (welfare unless it names another one this church may use). */
async function duesOf(churchId: string, formData: FormData | null, id?: string): Promise<Dues | null> {
  return resolveDues(churchId, id ?? (formData ? String(formData.get("duesId") ?? "") : ""));
}
const NO_DUES = { ok: false as const, error: "Those dues were not found, or need the Max plan." };

function fill(tpl: string, vars: Record<string, string>): string {
  return tpl
    .replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? "")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/ ([,.!?:])/g, "$1")
    .trim();
}

/** Set (or clear) a church-wide date dues start counting (fallback for members
 *  with no personal start). Cleared = dues aren't calculated until each member
 *  gets a start (set manually or auto-captured on their first recorded dues). */
export async function setChurchWelfareStart(formData: FormData) {
  const session = await requireManage("welfare");
  if (session.isDemo) return { ok: false as const, error: "Read-only demo." };
  const dues = await duesOf(session.churchId, formData);
  if (!dues) return NO_DUES;
  const dateStr = String(formData.get("welfareStart") ?? "").trim();
  if (dues.isWelfare) {
    await db.church.update({ where: { id: session.churchId }, data: { welfareStart: dateStr ? new Date(dateStr) : null } });
  } else {
    await db.churchDues.updateMany({ where: { id: dues.id, churchId: session.churchId }, data: { startDate: dateStr ? new Date(dateStr) : null } });
  }
  await audit(session, "update", "welfare-dues", `Set ${dues.name} start${dateStr ? ` to ${dateStr}` : " (cleared)"}`);
  revalidatePath("/app/welfare");
  return { ok: true as const };
}

/** Set (or clear) the date a member starts owing welfare dues. */
export async function setMemberWelfareStart(formData: FormData) {
  const session = await requireManage("welfare");
  if (session.isDemo) return { ok: false as const, error: "Read-only demo." };
  const personId = String(formData.get("personId") ?? "").trim();
  const dateStr = String(formData.get("welfareStart") ?? "").trim();
  if (!personId) return { ok: false as const, error: "No member." };
  // Only welfare keeps a start per member; other dues count from the church-wide start or each member's first payment.
  if (String(formData.get("duesId") ?? WELFARE) !== WELFARE) return { ok: false as const, error: "A personal start date is only for welfare." };
  await db.person.updateMany({
    where: { id: personId, churchId: session.churchId },
    data: { welfareStart: dateStr ? new Date(dateStr) : null },
  });
  await audit(session, "update", "welfare-dues", `Set welfare start for a member${dateStr ? ` to ${dateStr}` : " (cleared)"}`);
  revalidatePath("/app/welfare");
  return { ok: true as const };
}

/** Correct a single month's dues amount (human-error fix). */
export async function editWelfareDue(formData: FormData) {
  const session = await requireManage("welfare");
  if (session.isDemo) return { ok: false as const, error: "Read-only demo." };
  const id = String(formData.get("id") ?? "");
  const amount = parseFloat(String(formData.get("amount") ?? "0"));
  if (!id || !amount || amount <= 0) return { ok: false as const, error: "Enter a valid amount." };
  await db.welfareDue.updateMany({ where: { id, churchId: session.churchId }, data: { amount } });
  revalidatePath("/app/welfare");
  return { ok: true as const };
}

/** Save the editable welfare SMS templates (receipt + reminder). */
export async function saveWelfareTemplates(formData: FormData) {
  const session = await requireManage("welfare");
  if (session.isDemo) return { ok: false as const, error: "Read-only demo." };
  const dues = await duesOf(session.churchId, formData);
  if (!dues) return NO_DUES;
  const receipt = String(formData.get("receipt") ?? "").trim();
  const reminder = String(formData.get("reminder") ?? "").trim();
  if (dues.isWelfare) {
    await db.church.update({
      where: { id: session.churchId },
      data: { welfareDuesReceiptTemplate: receipt || null, welfareDuesReminderTemplate: reminder || null },
    });
  } else {
    await db.churchDues.updateMany({ where: { id: dues.id, churchId: session.churchId }, data: { receiptTemplate: receipt || null, reminderTemplate: reminder || null } });
  }
  revalidatePath("/app/welfare");
  return { ok: true as const };
}

/** Set (or update) the monthly welfare-dues rate for a given year. */
export async function setWelfareRate(formData: FormData) {
  const session = await requireManage("welfare");
  if (session.isDemo) return { ok: false as const, error: "Read-only demo." };
  const year = parseInt(String(formData.get("year") ?? ""), 10);
  const amount = parseFloat(String(formData.get("amount") ?? "0"));
  if (!year || year < 2000 || year > 2100) return { ok: false as const, error: "Enter a valid year." };
  if (!amount || amount <= 0) return { ok: false as const, error: "Enter a valid monthly amount." };
  const dues = await duesOf(session.churchId, formData);
  if (!dues) return NO_DUES;
  await db.welfareRate.upsert({
    where: { churchId_duesId_year: { churchId: session.churchId, duesId: dues.id, year } },
    create: { churchId: session.churchId, duesId: dues.id, year, amount },
    update: { amount },
  });
  await audit(session, "update", "welfare-rate", `${dues.name} rate for ${year} set to ${amount}/month`);
  revalidatePath("/app/welfare");
  return { ok: true as const };
}

/**
 * Record a member's welfare dues across a range of months in a year - e.g.
 * Jan-Oct 2025 at GHS 5/month creates a due for each month. Posts the batch
 * total as income into an account, and optionally texts the member.
 */
export async function recordWelfareDues(formData: FormData) {
  const session = await requireManage("welfare");
  if (session.isDemo) return { ok: false as const, error: "Read-only demo." };

  const personId = String(formData.get("personId") ?? "").trim();
  // Range: fromYear/fromMonth → toYear/toMonth. `year` is the legacy single-year
  // field - fall back to it for both ends when the range fields aren't sent.
  const legacyYear = parseInt(String(formData.get("year") ?? ""), 10);
  const fromYear = parseInt(String(formData.get("fromYear") ?? ""), 10) || legacyYear;
  const toYear = parseInt(String(formData.get("toYear") ?? ""), 10) || legacyYear;
  const fromMonth = parseInt(String(formData.get("fromMonth") ?? "1"), 10);
  const toMonth = parseInt(String(formData.get("toMonth") ?? "12"), 10);
  const overrideAmount = parseFloat(String(formData.get("amountPerMonth") ?? "0")) || 0;
  const notify = String(formData.get("notify") ?? "") === "on";

  if (!personId) return { ok: false as const, error: "Choose a member." };
  const dues = await duesOf(session.churchId, formData);
  if (!dues) return NO_DUES;
  if (!fromYear || !toYear) return { ok: false as const, error: "Choose a year." };
  if (fromMonth < 1 || fromMonth > 12 || toMonth < 1 || toMonth > 12) return { ok: false as const, error: "Choose valid months." };
  if (fromYear > toYear || (fromYear === toYear && fromMonth > toMonth)) return { ok: false as const, error: "The start must be on or before the end." };

  const member = await db.person.findFirst({ where: { id: personId, churchId: session.churchId }, select: { firstName: true, lastName: true, welfareStart: true } });
  if (!member) return { ok: false as const, error: "Member not found." };

  // Build every (year, month) cell in the range, chronologically.
  const cells: { year: number; month: number }[] = [];
  let cy = fromYear, cm = fromMonth;
  while (cy < toYear || (cy === toYear && cm <= toMonth)) {
    cells.push({ year: cy, month: cm });
    cm++; if (cm > 12) { cm = 1; cy++; }
    if (cells.length > 1200) break; // safety cap (~100 years)
  }

  // Amount per cell: an explicit override applies to every month; otherwise use
  // that year's set rate. Any year in the range without a rate (and no override)
  // can't be priced - tell the admin which years need a rate.
  const rateRows = await db.welfareRate.findMany({ where: { churchId: session.churchId, duesId: dues.id }, select: { year: true, amount: true } });
  const rateByYear = new Map(rateRows.map((r) => [r.year, Number(r.amount)]));
  const amountFor = (y: number) => (overrideAmount > 0 ? overrideAmount : (rateByYear.get(y) ?? 0));

  if (overrideAmount <= 0) {
    const missing = [...new Set(cells.map((c) => c.year))].filter((y) => !rateByYear.get(y));
    if (missing.length) return { ok: false as const, error: `Set a monthly rate for ${missing.join(", ")} first, or enter an amount to use for all months.` };
  }

  // What these months already held: re-recording a paid month only adds the difference to the accounts.
  // (It used to post the full amount again, counting the same dues twice.)
  const existing = await db.welfareDue.findMany({
    where: { churchId: session.churchId, duesId: dues.id, personId, OR: cells.map((c) => ({ year: c.year, month: c.month })) },
    select: { amount: true },
  });
  const alreadyPosted = existing.reduce((s, d) => s + Number(d.amount), 0);

  await db.$transaction(
    cells.map((c) =>
      db.welfareDue.upsert({
        where: { churchId_duesId_personId_year_month: { churchId: session.churchId, duesId: dues.id, personId, year: c.year, month: c.month } },
        create: { churchId: session.churchId, duesId: dues.id, personId, year: c.year, month: c.month, amount: amountFor(c.year) },
        update: { amount: amountFor(c.year) },
      }),
    ),
  );

  // First time we record dues for this member, capture their start (the earliest
  // month of this record) so "owed" counts from when they actually began.
  if (dues.isWelfare && !member.welfareStart) {
    await db.person.update({
      where: { id: personId },
      data: { welfareStart: new Date(fromYear, fromMonth - 1, 1) },
    });
  }

  const total = cells.reduce((s, c) => s + amountFor(c.year), 0);
  const rangeLabel = `${MONTHS[fromMonth - 1]} ${fromYear} - ${MONTHS[toMonth - 1]} ${toYear}`;

  // Post the collected dues as income into the chosen account.
  const { postLedgerToAccount } = await import("@/lib/data/accounts");
  await postLedgerToAccount(session.churchId, {
    description: `${dues.isWelfare ? "Welfare dues" : dues.name} - ${member.firstName} ${member.lastName} (${rangeLabel})`,
    category: dues.category,
    fund: dues.fund,
    amount: total - alreadyPosted,
    accountId: String(formData.get("accountId") ?? "").trim() || null,
  });

  let texted = false;
  if (notify) {
    const { memberOwedSummary } = await import("@/lib/data/welfare");
    const [summary, church] = await Promise.all([
      memberOwedSummary(session.churchId, personId, dues),
      db.church.findUnique({ where: { id: session.churchId }, select: { welfareDuesReceiptTemplate: true } }),
    ]);
    const receiptTpl = (dues.isWelfare ? church?.welfareDuesReceiptTemplate : dues.receiptTemplate) || defaultDuesReceipt(dues);
    if (summary.phone) {
      const balance = summary.owed > 0 ? `Balance still owing: GHS ${summary.owed.toLocaleString()}.` : "You're fully paid up. Thank you!";
      const msg = fill(receiptTpl, {
        title: summary.title,
        name: summary.firstName,
        amount: total.toLocaleString(),
        months: rangeLabel,
        church: summary.churchName,
        owed: summary.owed.toLocaleString(),
        balance,
      });
      try {
        const { sendChurchSms } = await import("@/lib/sms/credits");
        const res = await sendChurchSms(session.churchId, summary.phone, msg, { note: `${dues.name} receipt` });
        texted = res.ok;
      } catch { /* SMS must not block recording */ }
    }
  }

  await audit(session, "create", "welfare-dues", `Recorded ${cells.length} month(s) ${dues.name} (${total}) for ${member.firstName} ${member.lastName}`);
  revalidatePath("/app/welfare");
  revalidatePath("/app/accounting");
  return { ok: true as const, months: cells.length, total, texted };
}

export async function deleteWelfareDue(formData: FormData) {
  const session = await requireManage("welfare");
  if (session.isDemo) return;
  const id = String(formData.get("id"));
  const due = await db.welfareDue.findFirst({ where: { id, churchId: session.churchId }, select: { amount: true, year: true, month: true, duesId: true } });
  if (!due) return;
  await moveToBin(session, "welfareDue", "WelfareDue", id);
  await db.welfareDue.deleteMany({ where: { id, churchId: session.churchId } });
  // Recorded dues were posted to Accounting, so take them back out.
  const { postCorrection } = await import("@/lib/data/accounts");
  const dues = (await resolveDues(session.churchId, due.duesId)) ?? { name: "Dues", category: "Dues", fund: "Dues" };
  await postCorrection(session.churchId, { what: `${dues.name} for ${due.month}/${due.year} deleted`, category: dues.category, fund: dues.fund, change: -Number(due.amount) });
  revalidatePath("/app/welfare");
}

/** Full welfare history for one member (for the drill-down view). */
export async function memberDuesDetail(personId: string, duesId: string = WELFARE) {
  const session = await requireModule("welfare");
  const dues = await resolveDues(session.churchId, duesId);
  const { getMemberDuesDetail } = await import("@/lib/data/welfare");
  return getMemberDuesDetail(session.churchId, personId, dues ?? undefined);
}

/** Build owing-reminder messages for members who owe (and have a phone). */
async function buildOwingMessages(churchId: string, dues: Dues, onlyPersonId?: string) {
  const { getWelfareData } = await import("@/lib/data/welfare");
  const [data, church] = await Promise.all([
    getWelfareData(churchId, undefined, undefined, dues),
    db.church.findUnique({ where: { id: churchId }, select: { name: true, welfareDuesReminderTemplate: true } }),
  ]);
  const churchName = church?.name ?? "your church";
  const tpl = (dues.isWelfare ? church?.welfareDuesReminderTemplate : dues.reminderTemplate) || defaultDuesReminder(dues);
  // People locked by the plan's member limit get no reminders.
  const { notLockedWhere } = await import("@/lib/member-lock");
  const withPhone = await db.person.findMany({
    where: { churchId, status: { not: "inactive" }, phone: { not: null }, ...(await notLockedWhere(churchId)) },
    select: { id: true, firstName: true, title: true, phone: true },
  });
  const phoneMap = new Map(withPhone.map((p) => [p.id, { firstName: p.firstName, title: p.title ?? "", phone: p.phone! }]));

  return data.members
    .filter((m) => m.owed > 0 && phoneMap.has(m.id) && (!onlyPersonId || m.id === onlyPersonId))
    .map((m) => {
      const p = phoneMap.get(m.id)!;
      return {
        phone: p.phone,
        text: fill(tpl, { title: p.title, name: p.firstName, church: churchName, owed: m.owed.toLocaleString() }),
      };
    });
}

export async function previewOwingReminders(onlyPersonId?: string, duesId: string = WELFARE) {
  const session = await requireModule("welfare");
  const dues = await resolveDues(session.churchId, duesId);
  if (!dues) return NO_DUES;
  const { segmentsFor } = await import("@/config/sms");
  const { getSmsBalance } = await import("@/lib/sms/credits");
  const [messages, balance] = await Promise.all([
    buildOwingMessages(session.churchId, dues, onlyPersonId),
    getSmsBalance(session.churchId),
  ]);
  const cost = messages.reduce((s, m) => s + segmentsFor(m.text), 0);
  return { ok: true as const, recipients: messages.length, cost, balance, remaining: balance - cost, enough: balance >= cost };
}

export async function sendOwingReminders(onlyPersonId?: string, duesId: string = WELFARE) {
  const session = await requireManage("welfare");
  if (session.isDemo) return { ok: false as const, error: "Read-only demo." };
  const dues = await resolveDues(session.churchId, duesId);
  if (!dues) return NO_DUES;
  const messages = await buildOwingMessages(session.churchId, dues, onlyPersonId);
  if (messages.length === 0) return { ok: false as const, error: "No members owe dues (or none have a phone)." };

  const { sendChurchSms } = await import("@/lib/sms/credits");
  let sent = 0;
  for (const m of messages) {
    const res = await sendChurchSms(session.churchId, m.phone, m.text, { note: `${dues.name} reminder` });
    if (!res.ok && res.insufficient) {
      if (sent === 0) return { ok: false as const, error: `Not enough SMS credits - need ${res.cost}, have ${res.balance}.` };
      break;
    }
    if (res.ok) sent += res.sent;
  }
  await audit(session, "send", "welfare", `Sent ${sent} ${dues.name} reminder(s)`);
  revalidatePath("/app/welfare");
  return { ok: true as const, sent };
}

export async function createWelfareRecord(formData: FormData) {
  const session = await requireManage("welfare");
  if (session.isDemo) return;

  const kind = String(formData.get("kind") ?? "aid") === "dues" ? "dues" : "aid";
  const dues = await duesOf(session.churchId, formData);
  if (!dues) return;
  const type = String(formData.get("type") ?? "financial");
  const amount = parseFloat(String(formData.get("amount") ?? "0")) || null;
  const description = String(formData.get("description") ?? "").trim() || null;
  const dateStr = String(formData.get("date") ?? "").trim();
  const personId = String(formData.get("personId") ?? "").trim() || null;

  // Dues are welfare income - only members pay them, so a member is required and
  // the name comes from that member. Aid is money out to any recipient (member,
  // visitor, or a typed name).
  let recipientName = String(formData.get("recipientName") ?? "").trim();
  if (kind === "dues") {
    if (!personId) return;
    const member = await db.person.findFirst({ where: { id: personId, churchId: session.churchId }, select: { firstName: true, lastName: true } });
    if (!member) return;
    recipientName = `${member.firstName} ${member.lastName}`.trim();
  }
  if (!recipientName) return;

  const rec = await db.welfareRecord.create({
    data: {
      churchId: session.churchId,
      duesId: dues.id,
      kind,
      recipientName,
      type: kind === "dues" ? "dues" : type,
      amount,
      description,
      personId,
      ...(dateStr ? { date: new Date(dateStr) } : {}),
    },
  });

  // Post to the account: dues add money, aid deducts it.
  if (amount && amount > 0) {
    const { postLedgerToAccount } = await import("@/lib/data/accounts");
    await postLedgerToAccount(session.churchId, {
      description: dues.isWelfare
        ? (kind === "dues" ? `Welfare dues - ${recipientName}` : `Welfare aid - ${recipientName}`)
        : `${dues.name} - ${kind === "dues" ? "from" : "paid to"} ${recipientName}`,
      category: dues.isWelfare ? (kind === "dues" ? "Welfare Dues" : "Welfare") : dues.category,
      fund: dues.fund,
      amount: kind === "dues" ? amount : -amount,
      accountId: String(formData.get("accountId") ?? "").trim() || null,
    });
  }

  await audit(session, "create", "welfare", `${dues.name} ${kind === "dues" ? "from" : "paid out to"} ${recipientName}${amount ? ` (${amount})` : ""}`, rec.id);
  revalidatePath("/app/welfare");
  revalidatePath("/app/accounting");
}

export async function deleteWelfareRecord(formData: FormData) {
  const session = await requireManage("welfare");
  if (session.isDemo) return;

  const id = String(formData.get("id"));
  const rec = await db.welfareRecord.findFirst({ where: { id, churchId: session.churchId }, select: { recipientName: true } });
  await moveToBin(session, "welfareRecord", "WelfareRecord", id);
  await db.welfareRecord.deleteMany({ where: { id, churchId: session.churchId } });
  if (rec) await audit(session, "delete", "welfare", `Deleted welfare for ${rec.recipientName}`, id);
  revalidatePath("/app/welfare");
}

/* ── Other dues (Max): add, rename, archive ── */

async function requireDuesAdmin() {
  const session = await requireManage("welfare");
  if (session.isDemo) return { session, error: "Read-only demo." };
  const { churchHasFeature } = await import("@/lib/plan-gate-server");
  if (!(await churchHasFeature(session.churchId, "custom-dues"))) return { session, error: "More dues besides welfare come with the Max plan." };
  return { session, error: null };
}

/** Add dues besides welfare, e.g. "Building levy". Returns the new id so the page can open it. */
export async function createChurchDues(formData: FormData) {
  const { session, error } = await requireDuesAdmin();
  if (error) return { ok: false as const, error };
  const name = String(formData.get("name") ?? "").trim().slice(0, 40);
  const dateStr = String(formData.get("startDate") ?? "").trim();
  if (name.length < 2) return { ok: false as const, error: "Give the dues a name, e.g. Building levy." };
  if (/^welfare$/i.test(name)) return { ok: false as const, error: "Welfare is already there. Choose another name." };
  const count = await db.churchDues.count({ where: { churchId: session.churchId, archivedAt: null } });
  if (count >= 12) return { ok: false as const, error: "Up to 12 dues. Archive one you no longer use first." };
  const taken = await db.churchDues.findFirst({ where: { churchId: session.churchId, archivedAt: null, name: { equals: name, mode: "insensitive" } }, select: { id: true } });
  if (taken) return { ok: false as const, error: "There are already dues with that name." };
  const row = await db.churchDues.create({ data: { churchId: session.churchId, name, startDate: dateStr ? new Date(dateStr) : null } });
  await audit(session, "create", "welfare-dues", `Added dues: ${name}`, row.id);
  revalidatePath("/app/welfare");
  return { ok: true as const, id: row.id };
}

export async function renameChurchDues(formData: FormData) {
  const { session, error } = await requireDuesAdmin();
  if (error) return { ok: false as const, error };
  const id = String(formData.get("id") ?? "");
  const name = String(formData.get("name") ?? "").trim().slice(0, 40);
  if (name.length < 2 || /^welfare$/i.test(name)) return { ok: false as const, error: "Choose another name." };
  const r = await db.churchDues.updateMany({ where: { id, churchId: session.churchId, archivedAt: null }, data: { name } });
  if (!r.count) return { ok: false as const, error: "Dues not found." };
  await audit(session, "update", "welfare-dues", `Renamed dues to ${name}`, id);
  revalidatePath("/app/welfare");
  return { ok: true as const };
}

/** Hide dues the church no longer collects. Its payments and records stay (and stay in Accounting). */
export async function archiveChurchDues(formData: FormData) {
  const { session, error } = await requireDuesAdmin();
  if (error) return { ok: false as const, error };
  const id = String(formData.get("id") ?? "");
  const r = await db.churchDues.updateMany({ where: { id, churchId: session.churchId, archivedAt: null }, data: { archivedAt: new Date() } });
  if (!r.count) return { ok: false as const, error: "Dues not found." };
  await audit(session, "update", "welfare-dues", "Archived dues", id);
  revalidatePath("/app/welfare");
  return { ok: true as const };
}
