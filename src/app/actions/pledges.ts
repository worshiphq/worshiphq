"use server";

import { revalidatePath } from "next/cache";
import { requireModule, requireManage } from "@/lib/auth";
import { db } from "@/lib/db";
import { sendChurchSms } from "@/lib/sms/credits";
import { audit } from "@/lib/audit";
import { moveToBin } from "@/lib/recycle-bin";
import {
  DEFAULT_PLEDGE_TEMPLATE,
  DEFAULT_PLEDGE_PAYMENT_TEMPLATE,
  DEFAULT_PLEDGE_REMINDER_TEMPLATE,
  money,
  fill,
} from "@/lib/pledges/templates";
import type { GiftMethod } from "@prisma/client";
import { ownedId } from "@/lib/tenant";
import { queryPledges } from "@/lib/data/pledges";

const METHOD_FROM_LABEL: Record<string, GiftMethod> = {
  "MTN MoMo": "MTN_MoMo",
  "Telecel Cash": "Telecel_Cash",
  AirtelTigo: "AirtelTigo",
  Card: "Card",
  Cash: "Cash",
};

export async function createCampaign(formData: FormData) {
  const session = await requireManage("pledges");
  if (session.isDemo) return;

  const name = String(formData.get("name") ?? "").trim();
  const goal = parseFloat(String(formData.get("goal") ?? "0"));
  if (!name || goal <= 0) return;

  const endsAt = String(formData.get("endsAt") ?? "").trim();

  await db.campaign.create({
    data: {
      churchId: session.churchId,
      name,
      goal,
      ...(endsAt ? { endsAt: new Date(endsAt) } : {}),
    },
  });

  revalidatePath("/app/pledges");
}

export async function deleteCampaign(formData: FormData) {
  const session = await requireManage("pledges");
  if (session.isDemo) return;

  const id = String(formData.get("id"));
  await moveToBin(session, "campaign", "Campaign", id);
  await db.campaign.deleteMany({ where: { id, churchId: session.churchId } });
  revalidatePath("/app/pledges");
}

/**
 * Record a pledge for an existing member (phone pulled from their record) or a
 * visitor (name + phone typed in), optionally toward a campaign or harvest.
 * Sends an editable SMS confirmation, just like tithes.
 */
export async function createPledge(formData: FormData) {
  const session = await requireManage("pledges");
  if (session.isDemo) return { ok: false, error: "Read-only demo." };

  const donorType = String(formData.get("donorType") ?? "member").trim() === "visitor" ? "visitor" : "member";
  const personId = String(formData.get("personId") ?? "").trim() || null;
  const amount = parseFloat(String(formData.get("amount") ?? "0"));
  if (!amount || amount <= 0) return { ok: false, error: "Enter a valid amount." };

  let donorName = String(formData.get("donorName") ?? "").trim();
  let donorPhone = String(formData.get("donorPhone") ?? "").trim() || null;

  // For members, take the name/phone straight off their record.
  if (donorType === "member") {
    if (!personId) return { ok: false, error: "Choose a member." };
    const person = await db.person.findFirst({
      where: { id: personId, churchId: session.churchId },
      select: { firstName: true, lastName: true, phone: true },
    });
    if (!person) return { ok: false, error: "Member not found." };
    // People locked by the plan's member limit can't make new pledges until the church renews or upgrades.
    const { lockedAddError } = await import("@/lib/member-lock");
    const lockedMsg = await lockedAddError(session.churchId, [personId]);
    if (lockedMsg) return { ok: false, error: lockedMsg };
    donorName = `${person.firstName} ${person.lastName}`.trim();
    donorPhone = person.phone ?? donorPhone;
  }
  if (!donorName) return { ok: false, error: "Enter the pledger's name." };

  const campaignId = await ownedId("campaign", String(formData.get("campaignId") ?? "").trim() || null, session.churchId);
  const harvestId = await ownedId("harvest", String(formData.get("harvestId") ?? "").trim() || null, session.churchId);
  const dueAtStr = String(formData.get("dueAt") ?? "").trim();
  const notes = String(formData.get("notes") ?? "").trim() || null;
  const notify = String(formData.get("notify") ?? "on") !== "off";

  await db.pledge.create({
    data: {
      churchId: session.churchId,
      donorName,
      donorPhone,
      donorType,
      amount,
      notes,
      ...(personId && donorType === "member" ? { personId } : {}),
      ...(campaignId ? { campaignId } : {}),
      ...(harvestId ? { harvestId } : {}),
      ...(dueAtStr ? { dueAt: new Date(dueAtStr) } : {}),
    },
  });

  if (notify && donorPhone) {
    const church = await db.church.findUnique({
      where: { id: session.churchId },
      select: { name: true, pledgeReceiptTemplate: true },
    });
    const due = dueAtStr
      ? `, due ${new Date(dueAtStr).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}`
      : "";
    const msg = fill(church?.pledgeReceiptTemplate || DEFAULT_PLEDGE_TEMPLATE, {
      name: donorName,
      amount: money(amount),
      church: church?.name ?? "your church",
      due,
    });
    await sendChurchSms(session.churchId, donorPhone, msg, { note: "Pledge confirmation" });
  }

  await audit(session, "create", "pledge", `Pledge of ${amount} by ${donorName}`);
  revalidatePath("/app/pledges");
  revalidatePath("/app/harvest");
  return { ok: true };
}

/** Record a part-payment against a pledge, keep the ledger, and text a receipt. */
export async function recordPledgePayment(formData: FormData) {
  const session = await requireManage("pledges");
  if (session.isDemo) return { ok: false, error: "Read-only demo." };

  const id = String(formData.get("id"));
  const payment = parseFloat(String(formData.get("payment") ?? "0"));
  if (!payment || payment <= 0) return { ok: false, error: "Enter a valid amount." };

  const pledge = await db.pledge.findFirst({
    where: { id, churchId: session.churchId },
    select: { id: true, fulfilled: true, amount: true, campaignId: true, donorName: true, donorPhone: true, harvest: { select: { year: true } } },
  });
  if (!pledge) return { ok: false, error: "Pledge not found." };

  const method = METHOD_FROM_LABEL[String(formData.get("method") ?? "Cash")] ?? "Cash";
  const note = String(formData.get("note") ?? "").trim() || null;
  const notify = String(formData.get("notify") ?? "on") !== "off";

  await db.pledgePayment.create({
    data: { churchId: session.churchId, pledgeId: pledge.id, amount: payment, method, note },
  });

  const newFulfilled = Math.min(Number(pledge.amount), Number(pledge.fulfilled) + payment);
  await db.pledge.update({ where: { id }, data: { fulfilled: newFulfilled } });

  if (pledge.campaignId) {
    await db.campaign.updateMany({
      where: { id: pledge.campaignId, churchId: session.churchId },
      data: { raised: { increment: payment } },
    });
  }

  if (notify && pledge.donorPhone) {
    const church = await db.church.findUnique({
      where: { id: session.churchId },
      select: { name: true },
    });
    const msg = fill(DEFAULT_PLEDGE_PAYMENT_TEMPLATE, {
      name: pledge.donorName,
      amount: money(payment),
      paid: money(newFulfilled),
      total: money(Number(pledge.amount)),
      church: church?.name ?? "your church",
    });
    await sendChurchSms(session.churchId, pledge.donorPhone, msg, { note: "Pledge payment receipt" });
  }

  const { postLedgerToAccount } = await import("@/lib/data/accounts");
  await postLedgerToAccount(session.churchId, {
    // Money pledged toward a harvest is harvest money: the accounts and a levy on Harvest must agree with the Harvest page.
    ...(pledge.harvest
      ? { description: `Harvest ${pledge.harvest.year} - pledge payment, ${pledge.donorName}`, category: "Harvest", fund: "Harvest" }
      : { description: `Pledge payment - ${pledge.donorName}`, category: "Pledge", fund: "Pledges" }),
    amount: payment,
    accountId: String(formData.get("accountId") ?? "").trim() || null,
  });

  await audit(session, "create", "pledge-payment", `Payment ${payment} on ${pledge.donorName}'s pledge`, pledge.id);
  revalidatePath("/app/pledges");
  revalidatePath("/app/accounting");
  revalidatePath("/app/harvest");
  return { ok: true };
}

/** Say which harvest a pledge is for (or none). Its payments, past and future, then count toward that harvest. */
export async function setPledgeHarvest(formData: FormData) {
  const session = await requireManage("pledges");
  if (session.isDemo) return { ok: false, error: "Read-only demo." };
  const id = String(formData.get("id"));
  const wanted = String(formData.get("harvestId") ?? "").trim() || null;
  const harvest = wanted ? await db.harvest.findFirst({ where: { id: wanted, churchId: session.churchId }, select: { id: true, title: true, year: true } }) : null;
  if (wanted && !harvest) return { ok: false, error: "Harvest not found." };
  const pledge = await db.pledge.findFirst({ where: { id, churchId: session.churchId }, select: { id: true, donorName: true } });
  if (!pledge) return { ok: false, error: "Pledge not found." };
  await db.pledge.update({ where: { id: pledge.id }, data: { harvestId: harvest?.id ?? null } });
  await audit(session, "update", "pledge", harvest ? `${pledge.donorName}'s pledge is now for ${harvest.title} ${harvest.year}` : `${pledge.donorName}'s pledge is no longer for a harvest`, pledge.id);
  revalidatePath("/app/pledges");
  revalidatePath("/app/harvest");
  return { ok: true };
}

/**
 * The accounting entries made when these payments were recorded. A payment does not store its entry's id, so the entry
 * is the one with the same amount and giver, posted within two minutes of the payment. One that was already removed or
 * changed by hand in Accounting is not found, and so is never taken out twice.
 */
async function ledgerEntriesFor(churchId: string, donorName: string, payments: { amount: unknown; createdAt: Date }[]) {
  const ids: string[] = [];
  let missing = 0;
  for (const pay of payments) {
    const from = pay.createdAt.getTime();
    const entry = await db.transaction.findFirst({
      where: {
        churchId, amount: Number(pay.amount), id: { notIn: ids },
        date: { gte: new Date(from - 5_000), lte: new Date(from + 120_000) },
        OR: [{ description: `Pledge payment - ${donorName}` }, { AND: [{ description: { startsWith: "Harvest " } }, { description: { endsWith: ` - pledge payment, ${donorName}` } }] }],
      },
      orderBy: { date: "asc" },
      select: { id: true },
    });
    if (entry) ids.push(entry.id);
    else missing += Number(pay.amount);
  }
  return { ids, missing };
}

/** Deletes a pledge with its payments, and takes those payments out of the accounts and the campaign total too. */
export async function deletePledge(formData: FormData): Promise<{ ok: boolean; error?: string; removed?: number; missing?: number }> {
  const session = await requireManage("pledges");
  if (session.isDemo) return { ok: false, error: "Read-only demo." };

  const id = String(formData.get("id"));
  const p = await db.pledge.findFirst({
    where: { id, churchId: session.churchId },
    select: { donorName: true, campaignId: true, payments: { orderBy: { createdAt: "asc" }, select: { amount: true, createdAt: true } } },
  });
  if (!p) return { ok: false, error: "Pledge not found." };
  const paid = p.payments.reduce((s, x) => s + Number(x.amount), 0);
  const { ids, missing } = await ledgerEntriesFor(session.churchId, p.donorName, p.payments);

  // Everything goes into the bin together, so restoring the pledge puts the same accounting entries back.
  const binned = await moveToBin(session, "pledge", "Pledge", id, {
    alsoRoots: ids.map((x) => ({ model: "Transaction" as const, id: x })),
    extra: p.campaignId && paid ? { campaignId: p.campaignId, campaignRaised: paid } : undefined,
  });
  if (!binned) return { ok: false, error: "Couldn't delete this pledge. Nothing was changed. Please try again." };
  await db.$transaction([
    db.pledge.deleteMany({ where: { id, churchId: session.churchId } }),
    db.transaction.deleteMany({ where: { id: { in: ids }, churchId: session.churchId } }),
    ...(p.campaignId && paid ? [db.campaign.updateMany({ where: { id: p.campaignId, churchId: session.churchId }, data: { raised: { decrement: paid } } })] : []),
  ]);
  const removed = Math.round((paid - missing) * 100) / 100;
  await audit(session, "delete", "pledge", `Deleted ${p.donorName}'s pledge${removed ? ` and took its payments (${money(removed)}) out of accounting` : ""}`, id);
  revalidatePath("/app/pledges");
  revalidatePath("/app/accounting");
  revalidatePath("/app/harvest");
  return { ok: true, removed, missing };
}

/** Admin settings: when to auto-remind, and the message wording. */
export async function savePledgeSettings(formData: FormData) {
  const session = await requireManage("pledges");
  if (session.isDemo) return;

  const days = formData
    .getAll("reminderDays")
    .map((d) => parseInt(String(d)))
    .filter((n) => Number.isFinite(n) && n > 0)
    .sort((a, b) => b - a);

  await db.church.update({
    where: { id: session.churchId },
    data: {
      pledgeReminderDays: days,
      pledgeReceiptTemplate: String(formData.get("receiptTemplate") ?? "").trim() || null,
      pledgeReminderTemplate: String(formData.get("reminderTemplate") ?? "").trim() || null,
    },
  });

  revalidatePath("/app/pledges");
}

/** Manually nudge a single pledge now. */
export async function sendPledgeReminder(formData: FormData) {
  const session = await requireManage("pledges");
  if (session.isDemo) return { ok: false, error: "Read-only demo." };

  const id = String(formData.get("id"));
  const pledge = await db.pledge.findFirst({
    where: { id, churchId: session.churchId },
    select: { personId: true, donorName: true, donorPhone: true, amount: true, fulfilled: true, dueAt: true },
  });
  if (!pledge) return { ok: false, error: "Pledge not found." };
  if (!pledge.donorPhone) return { ok: false, error: "No phone number on this pledge." };
  const { isPersonLocked } = await import("@/lib/member-lock");
  if (await isPersonLocked(session.churchId, pledge.personId)) {
    return { ok: false, error: "This person is locked because your church is over its plan's member limit, so reminders are paused. Renew or upgrade to unlock them." };
  }

  const church = await db.church.findUnique({
    where: { id: session.churchId },
    select: { name: true, pledgeReminderTemplate: true },
  });
  const balance = Number(pledge.amount) - Number(pledge.fulfilled);
  const days = pledge.dueAt
    ? Math.max(0, Math.ceil((pledge.dueAt.getTime() - Date.now()) / 86_400_000))
    : 0;

  const msg = fill(church?.pledgeReminderTemplate || DEFAULT_PLEDGE_REMINDER_TEMPLATE, {
    name: pledge.donorName,
    total: money(Number(pledge.amount)),
    balance: money(balance),
    church: church?.name ?? "your church",
    days: String(days),
  });
  const res = await sendChurchSms(session.churchId, pledge.donorPhone, msg, { note: "Pledge reminder" });
  return res.ok ? { ok: true } : { ok: false, error: "Couldn't send - check your SMS credits." };
}

/** One page of pledges for a search, answered by the database. Called as the user types. */
export async function searchPledges(search: string, _filters: Record<string, never>, page: number) {
  const session = await requireModule("pledges");
  return queryPledges(session.churchId, search, page);
}
