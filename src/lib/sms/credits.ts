import "server-only";
import { routingForChurch } from "@/lib/sms/routing";
import { db } from "@/lib/db";
import { sendSms, type SmsRecipientResult } from "@/lib/integrations/sms";
import { toLogNumber, countStatuses, type LogNumber } from "@/lib/sms/delivery-status";
import { segmentsFor, smsNormalize } from "@/config/sms";
import { currentNameLine } from "@/lib/sms/message-name";
import { chargeRuleForChurch } from "@/lib/sms/intl";
import { normalisePhone } from "@/lib/phone";
import { isGhanaNumber } from "@/lib/sms/routing";

/** Recipients sent per provider call; credits are reserved per chunk. */
const SEND_CHUNK = 50;
/** The balance at which the Main Admin and Admins are alerted to top up. */
const LOW_CREDITS = 50;

export async function getSmsBalance(churchId: string): Promise<number> {
  const c = await db.church.findUnique({ where: { id: churchId }, select: { smsCredits: true } });
  return c?.smsCredits ?? 0;
}

/** Add (or remove, if negative) credits and log a ledger entry. Idempotent on `reference`. */
export async function addCredits(
  churchId: string,
  credits: number,
  kind: "topup" | "bonus" | "refund",
  opts?: {
    note?: string;
    reference?: string;
    amountGhs?: number;
    source?: "paystack" | "hubtel" | "granted" | "manual";
    /** The owner's own reason for an adjustment. Kept for the owner; the church never sees it. */
    adminNote?: string;
  },
): Promise<{ balance: number; created: boolean }> {
  // Idempotency: a Paystack reference is credited once. The ledger row is written first and the unique
  // (churchId, reference) index makes it the claim, so two deliveries at the same moment can't both credit.
  if (opts?.reference) {
    let claimId: string;
    try {
      const claim = await db.smsTransaction.create({
        data: {
          churchId, kind, credits, balanceAfter: 0,
          note: opts.note, reference: opts.reference,
          // Only named when there is one, so an ordinary send or top-up never touches this column.
          // Until sql/sms-audit-log.sql has run the column does not exist, and the one path that
          // sets it (the owner taking credits back) is the only one that can fail.
          ...(opts.adminNote ? { adminNote: opts.adminNote } : {}),
          amountGhs: opts.amountGhs ?? null,
          source: opts.source ?? (kind === "bonus" ? "granted" : null),
        },
        select: { id: true },
      });
      claimId = claim.id;
    } catch {
      return { balance: await getSmsBalance(churchId), created: false };
    }
    const after = await db.church.update({
      where: { id: churchId },
      data: { smsCredits: { increment: credits } },
      select: { smsCredits: true },
    });
    await db.smsTransaction.update({ where: { id: claimId }, data: { balanceAfter: after.smsCredits } });
    // A paid top-up (not a bonus/refund) is real money in: alert the platform owner, once, here on the claim.
    if (kind === "topup" && (opts.source === "paystack" || opts.source === "hubtel") && (opts.amountGhs ?? 0) > 0) {
      const { alertOwnerPayment } = await import("@/lib/billing/owner-alert");
      await alertOwnerPayment({ churchId, kind: "topup", what: `${credits.toLocaleString()} SMS credits`, amountGhs: opts.amountGhs!, provider: opts.source, reference: opts.reference });
    }
    return { balance: after.smsCredits, created: true };
  }

  const updated = await db.church.update({
    where: { id: churchId },
    data: { smsCredits: { increment: credits } },
    select: { smsCredits: true },
  });
  await db.smsTransaction.create({
    data: {
      churchId,
      kind,
      credits,
      balanceAfter: updated.smsCredits,
      note: opts?.note,
      reference: opts?.reference,
      ...(opts?.adminNote ? { adminNote: opts.adminNote } : {}),
      amountGhs: opts?.amountGhs ?? null,
      source: opts?.source ?? (kind === "bonus" ? "granted" : null),
    },
  });
  return { balance: updated.smsCredits, created: true };
}

/** How many recipient outcomes we keep on an audit row. A 2,000-person broadcast doesn't need every
 *  number in the log to answer "did it go out?", and an unbounded JSON column would bloat the table. */
const AUDIT_NUMBER_CAP = 2000;

/**
 * Record what went out. Never throws and never blocks a send: if the table has not been created yet,
 * or the write fails, the message has still been sent and billed, and losing the log entry must not
 * turn that into an error the church sees.
 */
/** Did a person at this church press send (a cookie session), or is this an automatic send (timer, public form)? */
export async function sentByPerson(churchId: string): Promise<boolean> {
  try {
    const { getSession } = await import("@/lib/auth");
    const session = await getSession();
    return !!(session && !session.isDemo && session.churchId === churchId);
  } catch {
    return false; // no request context: an automatic send
  }
}

/** A send of this kind already failed for this church in the last day, and is on record. */
export async function alreadyBlockedToday(churchId: string, label?: string): Promise<boolean> {
  try {
    const row = await db.smsAuditLog.findFirst({
      where: { churchId, label: label ?? null, sent: 0, createdAt: { gte: new Date(Date.now() - 24 * 3600_000) } },
      select: { id: true },
    });
    return !!row;
  } catch {
    return false;
  }
}

export async function logSmsSend(row: {
  churchId: string;
  label?: string;
  body: string;
  segments: number;
  recipients: number;
  sent: number;
  credits: number;
  senderName: string | null;
  results: SmsRecipientResult[];
  carrier?: string | null;
  costGhs?: number | null;
  communicationId?: string | null;
}): Promise<string | null> {
  try {
    // Who pressed send. A cron run, a public form or a webhook has no cookie, and getSession() throws
    // outside a request, so an unknown sender is the normal case rather than a failure.
    let sentById: string | null = null;
    let sentByName: string | null = null;
    try {
      const { getSession } = await import("@/lib/auth");
      const session = await getSession();
      if (session && !session.isDemo && session.churchId === row.churchId) {
        sentById = session.userId;
        sentByName = session.name ?? null;
      }
    } catch {
      // no request context - leave it as an automatic send
    }

    const numbers: LogNumber[] = row.results.slice(0, AUDIT_NUMBER_CAP).map((r) => toLogNumber(r, row.carrier));
    const counts = countStatuses(numbers);
    // Numbers past the cap are not listed, but their failures still count.
    for (const r of row.results.slice(AUDIT_NUMBER_CAP)) if (!r.ok) counts.failed++;
    const created = await db.smsAuditLog.create({
      data: {
        churchId: row.churchId,
        label: row.label ?? null,
        body: row.body,
        segments: row.segments,
        recipients: row.recipients,
        sent: row.sent,
        credits: row.credits,
        senderName: row.senderName,
        sentById,
        sentByName,
        trigger: sentById ? "manual" : "automatic",
        numbers: JSON.stringify(numbers),
        carrier: row.carrier ?? null,
        costGhs: row.costGhs ?? null,
        delivered: counts.delivered,
        failed: counts.failed,
        pending: counts.pending,
        // Nothing left to ask the carrier about: the row is final from the start.
        statusDone: counts.pending === 0,
        communicationId: row.communicationId ?? null,
      },
      select: { id: true },
    });
    return created.id;
  } catch (e) {
    console.error("[sms audit]", (e as Error).message);
    return null;
  }
}

export interface ChurchSmsResult {
  ok: boolean;
  sent: number;
  cost: number;
  balance: number;
  insufficient?: boolean;
  /** Per-recipient outcome, same order as the `to` list passed in, so the
   *  caller can log a detailed send audit (who got it, who didn't). */
  results?: SmsRecipientResult[];
  /** The SMS record this send was written to, for linking it to a campaign. */
  logId?: string | null;
  /** Ghana churches only: recipients outside Ghana in this send, and the credits they cost (worst case). */
  foreign?: { count: number; credits: number; perSegment: number };
}

/**
 * Send a billable, church-branded SMS to one or more recipients, deducting
 * credits from the church's wallet. Use this for ALL church-facing SMS
 * (broadcasts, birthday wishes, welcome messages). Platform auth SMS (signup /
 * teammate OTP) should call sendSms directly - those are on the platform's dime.
 */
export async function sendChurchSms(
  churchId: string,
  to: string | string[],
  rawMessage: string,
  opts?: {
    note?: string;
    /** A different text per recipient (e.g. "Hi {name}"), by position in `to`. Everything still goes out as ONE
     *  send with one record, a few at a time, instead of one slow send per person. */
    textFor?: (index: number) => string;
    /** The campaign this send belongs to, so delivery reports can update its history too. */
    communicationId?: string | null;
  },
): Promise<ChurchSmsResult> {
  const recipients = (Array.isArray(to) ? to : [to]).filter(Boolean);
  const message = smsNormalize(rawMessage);
  const textFor = opts?.textFor;
  const messageAt = (i: number) => (textFor ? smsNormalize(textFor(i)) : message);

  // Brand the message with the church's name so members know who it's from
  // (the SMS sender ID is the platform's, e.g. "HostHub").
  const church = await db.church.findUnique({
    where: { id: churchId },
    select: {
      name: true,
      smsSenderIdStatus: true,
      smsSenderId: true,
      smsPrefix: true,
      smsProvider: true,
      smsSenderIdProvider: true,
      isInternal: true,
      deletionRequestedAt: true,
      country: true,
    },
  });

  // A church waiting to be deleted is closed: nothing goes out in its name (birthdays, thank-yous, reminders).
  if (church?.deletionRequestedAt) {
    return { ok: false, sent: 0, cost: 0, balance: await getSmsBalance(churchId), results: recipients.map((r) => ({ to: normalisePhone(r) || r, ok: false })) };
  }

  // The hidden internal QA church never texts anyone and never spends credits: the send is logged as a stub so
  // the test can still see it in the church's SMS history.
  if (church?.isInternal) {
    const results = recipients.map((r) => ({ to: normalisePhone(r) || r, ok: true }));
    console.info(`[SMS:qa-stub] ${churchId} -> ${recipients.length} recipient(s)
  "${message}"`);
    const logId = await logSmsSend({
      churchId, label: opts?.note, body: message, segments: segmentsFor(message), recipients: recipients.length,
      sent: recipients.length, credits: 0, senderName: church.name, results, carrier: "stub", costGhs: 0,
      communicationId: opts?.communicationId,
    });
    return { ok: true, sent: recipients.length, cost: 0, balance: await getSmsBalance(churchId), results, logId };
  }

  // A church outside Ghana cannot buy credits yet, so its SMS is paused: the message goes to members by email instead,
  // inside the daily limits (see member-email.ts). Nothing is charged.
  if (church) {
    const { smsPausedFor, emailInsteadOfSms } = await import("@/lib/sms/member-email");
    if (smsPausedFor(church.country)) return emailInsteadOfSms(churchId, church.name, recipients, messageAt, opts?.note);
  }

  // Its own sender name only counts on the carrier that approved it. Empty means Hubtel: everything approved
  // before carriers could be chosen was approved there.
  const carrier = routingForChurch(church?.smsProvider).primary;
  const senderCarrier = church?.smsSenderIdProvider ?? "hubtel";
  // Approved by the networks, and still paid for: Max, or Pro with the Sender ID add-on (lib/billing/sender-addon).
  const senderApproved = church?.smsSenderIdStatus === "approved" && (await import("@/lib/billing/sender-addon").then((m) => m.senderIdInUse(churchId)).catch(() => true));
  const ownSender = senderApproved && senderCarrier === carrier;

  // The church name line, used to brand any message that goes out under a platform sender (e.g. Nalo for
  // international numbers, where the church's own Hubtel-approved sender does not apply).
  const nameLine = currentNameLine(church?.smsPrefix, church?.name ?? "WorshipHQ");
  // With its own approved sender name the church needs no name line on the primary (Hubtel) carrier.
  // Otherwise the line is the name it chose (full or short), or its full name until it chooses.
  const heading = ownSender ? null : nameLine;
  const smsText = heading ? `${heading}\n${message}` : message;

  const segments = segmentsFor(smsText);
  // Each recipient's own part count: a personal text can be longer for a long name.
  const segAt = (i: number) => (textFor ? segmentsFor(heading ? `${heading}\n${messageAt(i)}` : messageAt(i)) : segments);
  // Credits per recipient: segments x what one segment to that number costs this church. A Ghana church pays the
  // international price (45 credits a segment at Standard) for numbers outside Ghana; a church outside Ghana pays 1.
  const rule = await chargeRuleForChurch(churchId);
  const normalised = recipients.map((r) => normalisePhone(r));
  // An invalid number is never sent (and never charged), so it must not inflate the estimate either.
  const segList = recipients.map((_, i) => segAt(i) * (normalised[i]!.length >= 11 ? rule.perSegment(normalised[i]!) : 1));
  const foreignIdx = rule.ghanaChurch ? normalised.map((n, i) => (n.length >= 11 && !isGhanaNumber(n) ? i : -1)).filter((i) => i >= 0) : [];
  const foreign = foreignIdx.length ? { count: foreignIdx.length, credits: foreignIdx.reduce((a, i) => a + segList[i]!, 0), perSegment: rule.foreignPerSegment } : undefined;
  const maxSegments = Math.max(segments, ...segList);
  // Worst-case cost, used to gate whether we attempt the send at all.
  const estimatedCost = segList.reduce((a, b) => a + b, 0);

  const balance = await getSmsBalance(churchId);
  if (recipients.length === 0) return { ok: true, sent: 0, cost: 0, balance };
  if (balance < estimatedCost) {
    // A person sending by hand still gets a row (and the on-screen error), so they know why nothing went out.
    // An automatic send (a cron, no session) to a church that cannot afford it is skipped silently: nothing is tried
    // and no row is written, so a 0-credit church never fills the records with repeated blocked "we miss you" rows.
    // It resumes on its own once the church tops up, or, outside Ghana, once its messages go to members by email.
    const skipLog = !(await sentByPerson(churchId));
    const logId = skipLog ? null : await logSmsSend({
      churchId, label: opts?.note, body: message, segments: maxSegments,
      recipients: recipients.length, sent: 0, credits: 0,
      senderName: ownSender ? church?.smsSenderId : nameLine,
      results: recipients.map((r) => ({ to: r, ok: false, error: "Not enough SMS credits" })),
      communicationId: opts?.communicationId,
    });
    return { ok: false, sent: 0, cost: estimatedCost, balance, insufficient: true, logId, foreign };
  }

  // Credits are taken BEFORE each chunk is sent (only if the balance still covers it), and the unsent
  // part is handed back after. So sends running at the same time can never overspend the wallet, and a
  // send cut off half way has already paid for what went out.
  const senderId = senderApproved ? church?.smsSenderId ?? null : null;
  const results: SmsRecipientResult[] = [];
  let sent = 0;
  let cost = 0;
  let sendCostGhs = 0;
  const carriersUsed = new Set<string>();
  let ledgerId: string | null = null;
  let balanceAfter = balance;
  let ranOut = false;
  for (let i = 0; i < recipients.length; i += SEND_CHUNK) {
    const chunk = recipients.slice(i, i + SEND_CHUNK);
    const chunkSegs = segList.slice(i, i + SEND_CHUNK);
    const reserve = chunkSegs.reduce((a, b) => a + b, 0);
    const claimed = await db.church.updateMany({
      where: { id: churchId, smsCredits: { gte: reserve } },
      data: { smsCredits: { decrement: reserve } },
    });
    if (claimed.count === 0) {
      ranOut = true;
      for (const r of recipients.slice(i)) results.push({ to: r, ok: false, error: "Not enough SMS credits" });
      break;
    }
    let chunkSent = 0;
    let chunkCharged = 0;
    try {
      const sendOpts = { heading, senderId, platformHeading: nameLine, carrier: church?.smsProvider ?? null, senderCarrier, logged: true } as const;
      let chunkResults: SmsRecipientResult[];
      if (!textFor) {
        const res = await sendSms(chunk, message, sendOpts);
        sendCostGhs += res.costGhs ?? 0;
        for (const p of res.provider.split("+")) if (p) carriersUsed.add(p);
        chunkResults = res.results ?? chunk.map((r) => ({ to: r, ok: res.sentCount > 0 }));
      } else {
        // Personal texts: each one is its own message, sent a few at a time.
        chunkResults = new Array(chunk.length);
        let next = 0;
        await Promise.all(Array.from({ length: Math.min(5, chunk.length) }, async () => {
          while (next < chunk.length) {
            const k = next++;
            try {
              const res = await sendSms(chunk[k]!, messageAt(i + k), sendOpts);
              sendCostGhs += res.costGhs ?? 0;
              for (const p of res.provider.split("+")) if (p) carriersUsed.add(p);
              chunkResults[k] = res.results?.[0] ?? { to: chunk[k]!, ok: res.ok };
            } catch (e) {
              chunkResults[k] = { to: chunk[k]!, ok: false, error: (e as Error).message };
            }
          }
        }));
      }
      chunkResults.forEach((r, k) => { if (r.ok) { chunkSent++; chunkCharged += chunkSegs[k] ?? segments; } });
      results.push(...chunkResults);
    } finally {
      const unused = reserve - chunkCharged;
      const after = await db.church.update({
        where: { id: churchId },
        data: unused > 0 ? { smsCredits: { increment: unused } } : {},
        select: { smsCredits: true },
      });
      balanceAfter = after.smsCredits;
    }
    sent += chunkSent;
    cost += chunkCharged;
    if (chunkSent > 0) {
      // One ledger row per send, kept up to date chunk by chunk.
      const note =
        i + SEND_CHUNK < recipients.length || sent < recipients.length
          ? `${opts?.note ?? "Broadcast"} (${sent}/${recipients.length} delivered)`
          : opts?.note ?? `${recipients.length} recipient(s)`;
      if (ledgerId) {
        await db.smsTransaction.update({ where: { id: ledgerId }, data: { credits: -cost, balanceAfter, note } });
      } else {
        const row = await db.smsTransaction.create({
          data: { churchId, kind: "usage", credits: -cost, balanceAfter, note },
          select: { id: true },
        });
        ledgerId = row.id;
      }
    }
  }

  // Logged whether or not anything went out: "we tried and nothing was delivered" is exactly the
  // question a church asks later, so a failed send is worth a row too.
  const logId = await logSmsSend({
    churchId,
    label: opts?.note,
    body: message,
    segments: maxSegments,
    recipients: recipients.length,
    sent,
    credits: cost,
    senderName: ownSender ? senderId ?? nameLine : nameLine,
    carrier: [...carriersUsed].join("+") || null,
    costGhs: Math.round(sendCostGhs * 10000) / 10000,
    results,
    communicationId: opts?.communicationId,
  });

  // Told once, as the balance passes the line, not on every text after it.
  if (balance >= LOW_CREDITS && balanceAfter < LOW_CREDITS) {
    await (await import("@/lib/notify/push")).pushToTeam(churchId, { kind: "account", title: "SMS credits are running low", body: `${balanceAfter} credit${balanceAfter === 1 ? "" : "s"} left. Top up so your messages keep going out.`, url: "/app/settings?tab=billing" });
  }

  if (sent === 0) {
    return { ok: false, sent: 0, cost: estimatedCost, balance: balanceAfter, insufficient: ranOut || undefined, results, logId, foreign };
  }
  return { ok: true, sent, cost, balance: balanceAfter, results, logId, foreign };
}
