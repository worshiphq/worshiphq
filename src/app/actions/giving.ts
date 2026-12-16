"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { requireSession, assertCanWrite, assertCanDelete } from "@/lib/auth";
import { sendChurchSms } from "@/lib/sms/credits";
import { logAudit } from "@/lib/audit";
import { RecycleBin } from "@/lib/recycle-bin";
import type { GiftMethod } from "@prisma/client";
import type { ServicePick } from "@/lib/service-income/choose";

const YMD = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The service record (Service income) giving recorded on this date belongs to, made if needed. Null when the
 * person chose "Not linked to a service". Linking is plain data, so it works on every plan that has Giving.
 */
async function serviceLinkFor(session: { churchId: string; userId: string; name?: string | null }, rawDate: unknown, rawPick: unknown): Promise<string | null> {
  const { readServicePick, findOrCreateServiceIncome } = await import("@/lib/service-income/link");
  const pick = readServicePick(rawPick);
  if (!pick) return null;
  let ymd = String(rawDate ?? "").trim();
  if (!YMD.test(ymd)) {
    const [{ churchTzFor }, { ymdInTz }] = await Promise.all([import("@/lib/data/service-income"), import("@/lib/time/tz")]);
    ymd = ymdInTz(new Date(), await churchTzFor(session.churchId));
  }
  return findOrCreateServiceIncome(session.churchId, ymd, pick, { userId: session.userId, name: session.name ?? null });
}

function revalidateServiceIncome() {
  revalidatePath("/app/service-income");
  revalidatePath("/app/levies");
}

/** The services giving on this date can be linked to (the "Which service?" choice on the Giving forms). */
export async function loadServiceChoices(ymd: string) {
  const session = await requireSession();
  const { hasSection } = await import("@/lib/permissions");
  if (!hasSection(session, "giving") && !hasSection(session, "service-income")) return [];
  if (!YMD.test(String(ymd ?? ""))) return [];
  const { serviceChoicesOn } = await import("@/lib/service-income/link");
  return serviceChoicesOn(session.churchId, ymd);
}

/** What is already recorded for this fund on this date, so the collection form can warn before it is entered twice. */
export async function collectionAlreadyRecorded(fund: string, ymd: string): Promise<{ total: number; count: number }> {
  const session = await requireSession();
  const { hasSection } = await import("@/lib/permissions");
  const name = String(fund ?? "").trim();
  if (!hasSection(session, "giving") || !name || !YMD.test(String(ymd ?? ""))) return { total: 0, count: 0 };
  const [{ churchTzFor }, { zonedToUtc }, { shiftYmd }] = await Promise.all([import("@/lib/data/service-income"), import("@/lib/time/tz"), import("@/lib/service-income/types")]);
  const tz = await churchTzFor(session.churchId);
  const agg = await db.gift.aggregate({
    where: { churchId: session.churchId, fund: { name: { equals: name, mode: "insensitive" } }, date: { gte: zonedToUtc(ymd, "00:00", tz), lt: zonedToUtc(shiftYmd(ymd, 1), "00:00", tz) } },
    _sum: { amount: true }, _count: { _all: true },
  });
  return { total: Number(agg._sum.amount ?? 0), count: agg._count._all };
}

export async function deleteGift(id: string) {
  const session = await requireSession();
  assertCanDelete(session);
  const gift = await db.gift.findFirst({ where: { id, churchId: session.churchId }, select: { donorName: true, amount: true } });
  await RecycleBin.captureGift(session, id);
  await db.gift.deleteMany({ where: { id, churchId: session.churchId } });
  if (gift) await logAudit({ churchId: session.churchId, userId: session.userId, action: "delete", entity: "gift", entityId: id, detail: `Deleted GHS ${gift.amount} gift from ${gift.donorName}` });
  revalidatePath("/app/giving");
  revalidatePath("/app");
}

const METHOD_FROM_LABEL: Record<string, GiftMethod> = {
  "MTN MoMo": "MTN_MoMo",
  "Telecel Cash": "Telecel_Cash",
  AirtelTigo: "AirtelTigo",
  Card: "Card",
  Cash: "Cash",
  Bank: "Bank",
  "Bank transfer": "Bank",
};

/** A date from a form (YYYY-MM-DD) as midday, so timezones never shift the day; today if blank/invalid. */
function formDate(v: FormDataEntryValue | string | null | undefined): Date {
  const raw = String(v ?? "").trim();
  const d = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? new Date(`${raw}T12:00:00`) : null;
  return d && !Number.isNaN(d.getTime()) ? d : new Date();
}

export async function recordGift(formData: FormData) {
  const session = await requireSession();
  assertCanWrite(session, "giving");

  const donorName = String(formData.get("donor") ?? "").trim() || "Anonymous";
  const amount = Number(formData.get("amount") ?? 0);
  const fundName = String(formData.get("fund") ?? "").trim();
  const method = METHOD_FROM_LABEL[String(formData.get("method") ?? "Cash")] ?? "Cash";
  if (!amount || amount <= 0) return;

  // Resolve fund (create on the fly if it doesn't exist yet for this church).
  let fundId: string | undefined;
  if (fundName) {
    const fund =
      (await db.fund.findFirst({ where: { churchId: session.churchId, name: fundName } })) ??
      (await db.fund.create({ data: { churchId: session.churchId, name: fundName } }));
    fundId = fund.id;
  }

  // Try to match an existing member by full name. A single name ("Kofi") is not enough to know which member it is,
  // so it is left unmatched rather than attached to the first Kofi on the list.
  const [first, ...rest] = donorName.split(/\s+/);
  const person = rest.length
    ? await db.person.findFirst({ where: { churchId: session.churchId, firstName: first, lastName: rest.join(" ") }, select: { id: true } })
    : null;

  // Bank the gift into the chosen account (or the church default), or leave it "not banked yet" (cash still in hand).
  const chosenAccount = String(formData.get("accountId") ?? "").trim() || null;
  const notBanked = chosenAccount === "none";
  const { resolveAccountId } = await import("@/lib/data/accounts");
  const accountId = notBanked ? null : await resolveAccountId(session.churchId, chosenAccount);
  const serviceIncomeId = await serviceLinkFor(session, formData.get("date"), {
    name: formData.get("serviceName"), slotId: formData.get("serviceSlotId"), sessionId: formData.get("serviceSessionId"),
  });

  const gift = await db.gift.create({
    data: {
      churchId: session.churchId,
      branchId: session.branchId ?? undefined,
      personId: person?.id,
      donorName,
      fundId,
      amount,
      method,
      currency: "GHS",
      date: formDate(formData.get("date")),
      ...(accountId ? { accountId } : {}),
      pendingDeposit: notBanked,
      serviceIncomeId,
    },
  });

  await logAudit({ churchId: session.churchId, userId: session.userId, action: "create", entity: "gift", entityId: gift.id, detail: `Recorded GHS ${amount} from ${donorName}` });
  revalidatePath("/app/giving");
  if (serviceIncomeId) revalidateServiceIncome();
  revalidatePath("/app");
}

/**
 * Record a collection (offertory and similar) as ONE counted total, split by how
 * it was received: cash, Mobile Money, bank/card. Nobody is named: the church
 * counts it together and banks it together. Each part becomes one gift, banked
 * into its own account, so account balances and accounting stay right.
 */
export interface CollectionLine { method: string; amount: number; accountId?: string | null; /** received but not banked yet */ notBanked?: boolean }

export async function recordCollection(input: { fund: string; date: string; note?: string; lines: CollectionLine[]; serviceIncomeId?: string | null; service?: ServicePick | null }) {
  const session = await requireSession();
  assertCanWrite(session, "giving");
  if (session.isDemo) return { ok: false as const, error: "This is the read-only demo." };

  const fundName = (input.fund ?? "").trim();
  if (!fundName) return { ok: false as const, error: "Choose which fund this is for." };
  const { cleanCollectionLines, createCollectionGifts } = await import("@/lib/giving/collection");
  const lines = cleanCollectionLines(input.lines);
  if (lines.length === 0) return { ok: false as const, error: "Enter how much was collected." };

  // An optional service record (Service income) this collection belongs to. Only one of this church's.
  const { ownedId } = await import("@/lib/tenant");
  // Or the service chosen by name ("Which service?"), whose record is found or made for that date.
  let serviceIncomeId = input.serviceIncomeId ? await ownedId("serviceIncome", input.serviceIncomeId, session.churchId) : null;
  if (input.serviceIncomeId && !serviceIncomeId) return { ok: false as const, error: "That service record could not be found." };
  if (!serviceIncomeId && input.service) serviceIncomeId = await serviceLinkFor(session, input.date, input.service);

  const fund =
    (await db.fund.findFirst({ where: { churchId: session.churchId, name: { equals: fundName, mode: "insensitive" } } })) ??
    (await db.fund.create({ data: { churchId: session.churchId, name: fundName } }));

  const { resolveAccountId } = await import("@/lib/data/accounts");
  const { total } = await createCollectionGifts(db, session.churchId, {
    fundId: fund.id, fundName: fund.name, date: formDate(input.date), note: input.note, branchId: session.branchId, serviceIncomeId, lines,
    resolveAccount: (chosen) => resolveAccountId(session.churchId, chosen),
  });

  await logAudit({ churchId: session.churchId, userId: session.userId, action: "create", entity: "gift", detail: `Recorded ${fund.name} collection of GHS ${total} (${lines.length} part${lines.length === 1 ? "" : "s"})` });
  revalidatePath("/app/giving");
  revalidatePath("/app/accounting");
  if (serviceIncomeId) revalidateServiceIncome();
  revalidatePath("/app");
  return { ok: true as const, total };
}

export async function saveTitheTemplate(formData: FormData) {
  const session = await requireSession();
  assertCanWrite(session, "giving");
  const template = String(formData.get("template") ?? "").trim();
  if (!template) return { ok: false, error: "Template cannot be empty." };
  await db.church.update({
    where: { id: session.churchId },
    data: { titheReceiptTemplate: template },
  });
  revalidatePath("/app/giving");
  return { ok: true };
}

/** The date and service a whole batch was received at (both optional: today, not linked). */
export interface BatchOptions {
  date?: string | null;
  service?: ServicePick | null;
  /** Tithes only: text each member a receipt. Left out, receipts go only when the date is within the last week. */
  sendReceipts?: boolean;
}

export interface TitheEntry {
  /** Who gave, when they are on the church's list. Left out for a guest. */
  personId?: string | null;
  /** Someone who is not on the list and does not want to be (a relative passing through, say): the gift keeps the name, nobody is registered. */
  guest?: { name: string; phone?: string | null } | null;
  amount: number;
  method: string;
  /** Optional account the whole batch is banked into (else the default). */
  accountId?: string | null;
}

/**
 * Add a first-time visitor while recording tithes or another named gift. They become a visitor like any other: on the
 * Visitors list, with a follow-up task. Someone already on the list is never added twice: the same first name with the
 * same phone is that person, and the same full name with nothing to tell them apart is sent back to the search.
 */
export async function addGivingVisitor(input: { firstName: string; lastName?: string; phone?: string; date?: string }) {
  const session = await requireSession();
  assertCanWrite(session, "giving");
  const clean = (v: unknown, max: number) => String(v ?? "").trim().replace(/\s+/g, " ").slice(0, max);
  const firstName = clean(input.firstName, 60);
  const lastName = clean(input.lastName, 60);
  const phone = clean(input.phone, 25);
  if (!firstName) return { ok: false as const, error: "Type the visitor's first name." };
  if (phone) {
    const { isValidPhone, phoneValidityMessage } = await import("@/lib/phone");
    if (!isValidPhone(phone)) return { ok: false as const, error: phoneValidityMessage(phone) };
  }

  const select = { id: true, firstName: true, lastName: true, phone: true, photoUrl: true, status: true } as const;
  const same = (v: string) => ({ equals: v, mode: "insensitive" as const });
  const out = (p: { id: string; firstName: string; lastName: string; phone: string | null; photoUrl: string | null; status: string }, existing: boolean) =>
    ({ ok: true as const, existing, person: { id: p.id, name: `${p.firstName} ${p.lastName}`.trim(), phone: p.phone, photoUrl: p.photoUrl, isVisitor: p.status === "visitor" } });

  if (phone) {
    const { idsByPhone, phoneKeyOf } = await import("@/lib/data/person-search");
    const found = await db.person.findFirst({
      where: { churchId: session.churchId, id: { in: await idsByPhone(session.churchId, phoneKeyOf(phone)) }, firstName: same(firstName), status: { in: ["active", "visitor"] } },
      select,
    });
    if (found) return out(found, true);
  } else if (await db.person.findFirst({ where: { churchId: session.churchId, firstName: same(firstName), lastName: same(lastName), status: { in: ["active", "visitor"] } }, select: { id: true } })) {
    return { ok: false as const, error: `${`${firstName} ${lastName}`.trim()} is already on your list. Search for the name and pick them, or add a phone number if this is someone else.` };
  }

  const visitDate = input.date && YMD.test(input.date) ? formDate(input.date) : new Date();
  const { person, visitor } = await db.$transaction(async (tx) => {
    const person = await tx.person.create({ data: { churchId: session.churchId, firstName, lastName, phone: phone || null, status: "visitor" }, select });
    const visitor = await tx.visitor.create({ data: { churchId: session.churchId, personId: person.id, firstName, lastName, phone: phone || null, visitDate, lastVisit: visitDate }, select: { id: true } });
    return { person, visitor };
  });

  const name = `${firstName} ${lastName}`.trim();
  await logAudit({ churchId: session.churchId, userId: session.userId, action: "create", entity: "visitor", entityId: visitor.id, detail: `Added visitor ${name} while recording giving` });
  // Catching up on old records must not fill the follow-up list with people who came long ago.
  if (Date.now() - visitDate.getTime() <= 8 * 86400000) {
    const { createAutoFollowUp } = await import("@/lib/follow-ups/auto");
    await createAutoFollowUp({ churchId: session.churchId, type: "new_visitor", visitorId: visitor.id, title: `Follow up with visitor ${name}`, note: "Added while recording giving.", dueInDays: 2 });
  }
  revalidatePath("/app/visitors");
  return out(person, false);
}

type Giver = { id: string | null; name: string; phone: string | null };
/** Who each entry is from: a person of this church, or a guest by name only. Null when neither can be found. */
async function giversFor(churchId: string, entries: TitheEntry[]): Promise<(Giver | null)[]> {
  const ids = entries.flatMap((e) => (e.personId ? [e.personId] : []));
  const people = ids.length ? await db.person.findMany({ where: { id: { in: ids }, churchId }, select: { id: true, firstName: true, lastName: true, phone: true } }) : [];
  const byId = new Map(people.map((p) => [p.id, p]));
  const { isValidPhone } = await import("@/lib/phone");
  return entries.map((e) => {
    if (e.personId) {
      const p = byId.get(e.personId);
      return p ? { id: p.id, name: `${p.firstName} ${p.lastName}`.trim(), phone: p.phone } : null;
    }
    const name = String(e.guest?.name ?? "").trim().replace(/\s+/g, " ").slice(0, 120);
    const phone = String(e.guest?.phone ?? "").trim().slice(0, 25);
    return name ? { id: null, name, phone: isValidPhone(phone) ? phone : null } : null;
  });
}

export async function recordGivingBatch(fundName: string, entries: TitheEntry[], opts: BatchOptions = {}) {
  const session = await requireSession();
  assertCanWrite(session, "giving");
  // Amounts come from the browser: keep only real, positive ones (a negative or blank amount must never be saved).
  entries = entries.filter((e) => Number.isFinite(e.amount) && e.amount > 0);
  if (!entries.length) return { ok: false, error: "No entries to record." };
  if (!fundName.trim()) return { ok: false, error: "Fund name required." };

  const fund =
    (await db.fund.findFirst({ where: { churchId: session.churchId, name: { equals: fundName, mode: "insensitive" } } })) ??
    (await db.fund.create({ data: { churchId: session.churchId, name: fundName } }));

  const givers = await giversFor(session.churchId, entries);

  const { resolveAccountId } = await import("@/lib/data/accounts");
  const batchNotBanked = entries[0]?.accountId === "none";
  const batchAccountId = batchNotBanked ? null : await resolveAccountId(session.churchId, entries[0]?.accountId ?? null);
  const batchDate = opts.date && YMD.test(opts.date) ? formDate(opts.date) : new Date();
  const serviceIncomeId = await serviceLinkFor(session, opts.date, opts.service);

  let recorded = 0;
  for (const [i, entry] of entries.entries()) {
    const giver = givers[i];
    if (!giver) continue;
    const method = METHOD_FROM_LABEL[entry.method] ?? "Cash";
    await db.gift.create({
      data: {
        churchId: session.churchId,
        branchId: session.branchId ?? undefined,
        personId: giver.id,
        donorName: giver.name,
        fundId: fund.id,
        ...(batchAccountId ? { accountId: batchAccountId } : {}),
        pendingDeposit: batchNotBanked,
        amount: entry.amount,
        method,
        currency: "GHS",
        date: batchDate,
        serviceIncomeId,
      },
    });
    recorded++;
  }

  revalidatePath("/app/giving");
  if (serviceIncomeId) revalidateServiceIncome();
  revalidatePath("/app");
  return { ok: true, recorded };
}

export async function recordTitheBatch(entries: TitheEntry[], opts: BatchOptions = {}) {
  const session = await requireSession();
  assertCanWrite(session, "giving");
  // Amounts come from the browser: keep only real, positive ones (a negative or blank amount must never be saved).
  entries = entries.filter((e) => Number.isFinite(e.amount) && e.amount > 0);
  if (!entries.length) return { ok: false, error: "No entries to record." };

  const titheFund =
    (await db.fund.findFirst({ where: { churchId: session.churchId, name: { equals: "Tithes", mode: "insensitive" } } })) ??
    (await db.fund.create({ data: { churchId: session.churchId, name: "Tithes" } }));

  // Bank this batch into the chosen account, or the church's default.
  const { resolveAccountId } = await import("@/lib/data/accounts");
  const batchNotBanked = entries[0]?.accountId === "none";
  const batchAccountId = batchNotBanked ? null : await resolveAccountId(session.churchId, entries[0]?.accountId ?? null);
  const batchDate = opts.date && YMD.test(opts.date) ? formDate(opts.date) : new Date();
  const serviceIncomeId = await serviceLinkFor(session, opts.date, opts.service);
  // Catching up on old tithes must not text everyone a receipt (and spend credits) unless they ask for it.
  const sendReceipts = opts.sendReceipts ?? Date.now() - batchDate.getTime() <= 8 * 86400000;

  const [givers, church] = await Promise.all([
    giversFor(session.churchId, entries),
    db.church.findUnique({
      where: { id: session.churchId },
      select: { name: true, titheReceiptTemplate: true },
    }),
  ]);

  const defaultTemplate = "Dear {name}, your Tithe of GHS {amount} has been received by {church}. God Bless You for paying your Tithes to the Lord. Malachi 3:10 Shalom!";
  const template = church?.titheReceiptTemplate || defaultTemplate;

  let recorded = 0;
  let smsSent = 0;
  let insufficientCredits = false;

  for (const [i, entry] of entries.entries()) {
    const giver = givers[i];
    if (!giver) continue;

    const method = METHOD_FROM_LABEL[entry.method] ?? "Cash";
    const donorName = giver.name;

    const gift = await db.gift.create({
      data: {
        churchId: session.churchId,
        branchId: session.branchId ?? undefined,
        personId: giver.id,
        donorName,
        fundId: titheFund.id,
        ...(batchAccountId ? { accountId: batchAccountId } : {}),
        pendingDeposit: batchNotBanked,
        amount: entry.amount,
        method,
        currency: "GHS",
        date: batchDate,
        serviceIncomeId,
      },
    });
    recorded++;

    if (sendReceipts && giver.phone && !insufficientCredits) {
      const amountStr = entry.amount.toLocaleString("en-GH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      const msg = template
        .replace(/\{name\}/gi, donorName)
        .replace(/\{amount\}/gi, amountStr)
        .replace(/\{church\}/gi, church?.name ?? "your church");
      const smsResult = await sendChurchSms(session.churchId, giver.phone, msg, { note: "Tithe receipt" });
      if (smsResult.ok) {
        smsSent++;
        await db.gift.update({ where: { id: gift.id }, data: { receiptSent: true } });
      } else if (smsResult.insufficient) {
        insufficientCredits = true;
      }
    }
  }

  revalidatePath("/app/giving");
  if (serviceIncomeId) revalidateServiceIncome();
  revalidatePath("/app");

  return { ok: true, recorded, smsSent, insufficientCredits };
}
