import "server-only";
import { db } from "@/lib/db";
import { sendSms } from "@/lib/integrations/sms";
import { sendEmail } from "@/lib/integrations/email";
import type { GiftMethod } from "@prisma/client";
import { escapeHtml } from "@/lib/html";

/** Map a human label (form value / Paystack metadata) to the Gift method enum. */
export const GIFT_METHOD_FROM_LABEL: Record<string, GiftMethod> = {
  "MTN MoMo": "MTN_MoMo",
  MTN_MoMo: "MTN_MoMo",
  "Telecel Cash": "Telecel_Cash",
  Telecel_Cash: "Telecel_Cash",
  AirtelTigo: "AirtelTigo",
  Card: "Card",
  Cash: "Cash",
  Bank: "Bank",
};

/** Map a Paystack `channel` (returned on success) to a Gift method. */
export function methodFromPaystackChannel(channel?: string, hint?: string): GiftMethod {
  if (channel === "card") return "Card";
  if (channel === "mobile_money") return GIFT_METHOD_FROM_LABEL[hint ?? ""] ?? "MTN_MoMo";
  return GIFT_METHOD_FROM_LABEL[hint ?? ""] ?? "Card";
}

export interface OnlineGiftInput {
  churchId: string;
  reference: string;
  amountGhs: number;
  donorName: string;
  email?: string | null;
  phone?: string | null;
  fundName?: string | null;
  method?: GiftMethod;
  /** Answers to the church's own extra giving questions. */
  extra?: { label: string; value: string }[];
}

/**
 * Record an online gift, idempotently keyed on its Paystack `reference`.
 * Resolves the fund (creating it if new), tries to match an existing member by
 * name, creates the Gift, and sends an SMS + email receipt. Safe to call twice
 * for the same reference (e.g. webhook retries) - it will only create once.
 */
export async function recordOnlineGift(
  input: OnlineGiftInput,
): Promise<{ created: boolean; giftId?: string }> {
  const { churchId, reference } = input;

  // Idempotency: never create the same gift twice.
  const existing = await db.gift.findFirst({
    where: { churchId, reference },
    select: { id: true },
  });
  if (existing) return { created: false, giftId: existing.id };

  const donorName = input.donorName.trim() || "Anonymous";
  const amount = input.amountGhs;
  if (!amount || amount <= 0) return { created: false };

  // Resolve the fund. Only the church's own funds count: the name comes from a public form, so an
  // unknown one goes to General instead of creating a new fund (or landing in a receipt text).
  let fundId: string | undefined;
  let fundName: string | undefined;
  const wanted = input.fundName?.trim().slice(0, 80);
  if (wanted) {
    const fund =
      (await db.fund.findFirst({ where: { churchId, name: { equals: wanted, mode: "insensitive" } } })) ??
      (await db.fund.findFirst({ where: { churchId, name: { equals: "General", mode: "insensitive" } } })) ??
      (await db.fund.create({ data: { churchId, name: "General" } }));
    fundId = fund.id;
    fundName = fund.name;
  }

  // Try to match an existing member by name.
  // A single name ("Kofi") is not enough to know which member gave, so it stays unmatched.
  const [first, ...rest] = donorName.split(/\s+/);
  const person = rest.length
    ? await db.person.findFirst({ where: { churchId, firstName: first, lastName: rest.join(" ") }, select: { id: true } })
    : null;

  // The unique (churchId, reference) index makes this the claim: a second delivery at the same moment fails here.
  let created;
  try {
    created = await db.gift.create({
      data: {
        churchId,
        personId: person?.id,
        donorName,
        fundId,
        amount,
        method: input.method ?? "MTN_MoMo",
        currency: "GHS",
        reference,
        receiptSent: false,
        ...(input.extra?.length ? { extra: input.extra } : {}),
      },
    });
  } catch {
    const again = await db.gift.findFirst({ where: { churchId, reference }, select: { id: true } });
    return { created: false, giftId: again?.id };
  }
  const gift = created;

  // ── Send a receipt (SMS + email). Stub mode just logs. ──
  const church = await db.church.findUnique({
    where: { id: churchId },
    select: { name: true, hideAmounts: true, smsSenderId: true, smsSenderIdStatus: true, smsProvider: true, smsSenderIdProvider: true },
  });
  const churchName = church?.name ?? "your church";
  const amountStr = `GHc ${amount.toLocaleString("en-GH", { minimumFractionDigits: 2 })}`;
  const fundSuffix = fundName ? ` to the ${fundName}` : "";
  const churchSenderId =
    church?.smsSenderId && church.smsSenderIdStatus === "approved" && (await import("@/lib/billing/sender-addon").then((m) => m.senderIdInUse(churchId)).catch(() => true))
      ? church.smsSenderId
      : null;

  let receiptSent = false;
  if (input.phone) {
    const sms = await sendSms(
      input.phone,
      `${churchName}: We received your gift of ${amountStr}${fundSuffix}. Thank you & God bless you! Ref ${reference}`,
      { heading: null, senderId: churchSenderId, carrier: church?.smsProvider ?? null, senderCarrier: church?.smsSenderIdProvider ?? "hubtel", churchId },
    );
    receiptSent = receiptSent || sms.ok;
  }
  if (input.email) {
    const email = await sendEmail({
      to: input.email,
      subject: `Your giving receipt - ${churchName}`,
      html: receiptHtml({ churchName, donorName, amountStr, fundName, reference }),
      log: { churchId, name: `Gift receipt: ${donorName}`, segment: "receipt" },
    });
    receiptSent = receiptSent || email.ok;
  }

  if (receiptSent) {
    await db.gift.update({ where: { id: gift.id }, data: { receiptSent: true } });
  }

  // Lock-screen alerts are easy to read over a shoulder: a church that hides amounts gets no names or figures.
  await (await import("@/lib/notify/push")).pushToTeam(churchId, {
    kind: "giving", title: "Online gift received", url: "/app/giving",
    body: church?.hideAmounts ? "Someone just gave online. Open WorshipHQ to see it." : `${donorName} gave ${amountStr}${fundSuffix}.`,
  });

  return { created: true, giftId: gift.id };
}

function receiptHtml(o: {
  churchName: string;
  donorName: string;
  amountStr: string;
  fundName?: string | null;
  reference: string;
}): string {
  o = {
    churchName: escapeHtml(o.churchName),
    donorName: escapeHtml(o.donorName),
    amountStr: escapeHtml(o.amountStr),
    fundName: o.fundName ? escapeHtml(o.fundName) : o.fundName,
    reference: escapeHtml(o.reference),
  };
  return `
  <div style="font-family:system-ui,sans-serif;max-width:480px;margin:0 auto;padding:24px;color:#1c1a16">
    <h2 style="margin:0 0 4px;color:#0d7377">Thank you, ${o.donorName}</h2>
    <p style="margin:0 0 16px;color:#6b6560">${o.churchName} gratefully acknowledges your gift.</p>
    <table style="width:100%;border-collapse:collapse;font-size:14px">
      <tr><td style="padding:8px 0;color:#6b6560">Amount</td><td style="padding:8px 0;text-align:right;font-weight:700">${o.amountStr}</td></tr>
      ${o.fundName ? `<tr><td style="padding:8px 0;color:#6b6560">Fund</td><td style="padding:8px 0;text-align:right">${o.fundName}</td></tr>` : ""}
      <tr><td style="padding:8px 0;color:#6b6560">Reference</td><td style="padding:8px 0;text-align:right;font-family:monospace">${o.reference}</td></tr>
    </table>
    <p style="margin:16px 0 0;font-size:13px;color:#a09888">"Each of you should give what you have decided in your heart to give." - 2 Corinthians 9:7</p>
  </div>`;
}
