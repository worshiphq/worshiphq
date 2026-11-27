import "server-only";
import { db } from "@/lib/db";
import { sendEmail, emailRoomToday } from "@/lib/integrations/email";
import { textToHtml } from "@/lib/html";
import { isGhana } from "@/lib/billing/local-price";
import { ttlCached } from "@/lib/ttl-cache";
import { logSmsSend, getSmsBalance, alreadyBlockedToday, sentByPerson, type ChurchSmsResult } from "@/lib/sms/credits";
import {
  SMS_PAUSED_OUTSIDE_GHANA, MEMBER_EMAILS_PER_CHURCH_PER_DAY, MEMBER_EMAILS_ALL_CHURCHES_PER_DAY, EMAIL_KEPT_FOR_ESSENTIALS,
} from "@/config/member-email";

/** True when this church's SMS is paused: it is outside Ghana and the pause is on. */
export const smsPausedFor = (country: string | null | undefined) => SMS_PAUSED_OUTSIDE_GHANA && !isGhana(country);

export async function smsPausedForChurch(churchId: string): Promise<boolean> {
  const c = await db.church.findUnique({ where: { id: churchId }, select: { country: true } });
  return smsPausedFor(c?.country);
}

const startOfUtcDay = () => new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`);
/** Phone numbers are matched on their last 9 digits, so "0700 123 456" and "+256 700 123 456" are the same number. */
const last9 = (v: string | null | undefined) => (v ?? "").replace(/\D/g, "").slice(-9);

/** How many more member emails this church may send today, and the reason when that is none. Fails closed. */
export async function memberEmailAllowance(churchId: string): Promise<{ left: number; why: string }> {
  try {
    const since = startOfUtcDay();
    const [mine, all, room] = await Promise.all([
      db.smsAuditLog.aggregate({ where: { churchId, carrier: "email", createdAt: { gte: since } }, _sum: { sent: true } }),
      db.smsAuditLog.aggregate({ where: { carrier: "email", createdAt: { gte: since } }, _sum: { sent: true } }),
      emailRoomToday(),
    ]);
    const churchLeft = MEMBER_EMAILS_PER_CHURCH_PER_DAY - (mine._sum.sent ?? 0);
    const allLeft = MEMBER_EMAILS_ALL_CHURCHES_PER_DAY - (all._sum.sent ?? 0);
    const roomLeft = room.total - EMAIL_KEPT_FOR_ESSENTIALS;
    const left = Math.max(0, Math.min(churchLeft, allLeft, roomLeft));
    // The reason is the limit that is actually in the way, so a church is told which one it hit.
    const why = left === Math.max(0, churchLeft) && churchLeft <= Math.min(allLeft, roomLeft)
      ? `Your church has used its ${MEMBER_EMAILS_PER_CHURCH_PER_DAY} emails for today. It resets tomorrow.`
      : "Email is full across WorshipHQ for today. Please try again tomorrow.";
    return { left, why };
  } catch {
    return { left: 0, why: "Email could not be checked just now. Please try again shortly." };
  }
}

export type MemberEmailItem = { to: string; subject: string; text: string; replyTo?: string };

/**
 * Email members on a church's behalf, inside the daily limits. One email to one person each, never a list in "To".
 * Written to the church's SMS records (carrier "email") so each send is on record and counted against the limit.
 */
export async function sendMemberEmails(opts: { churchId: string; churchName: string; label?: string; items: MemberEmailItem[] }) {
  const { churchId, churchName, items } = opts;
  const { left, why } = await memberEmailAllowance(churchId);
  const ok: boolean[] = items.map(() => false);
  const errors: (string | undefined)[] = items.map(() => undefined);
  const todo: number[] = [];
  items.forEach((it, i) => {
    if (!it.to) errors[i] = "No email address on file";
    else if (todo.length >= left) errors[i] = why ?? "Daily email limit reached";
    else todo.push(i);
  });
  const limited = todo.length < items.filter((it) => !!it.to).length;

  const footer = `<p style="margin-top:24px;font-size:12px;color:#7a7a7a">Sent by ${textToHtml(churchName)} through WorshipHQ.</p>`;
  for (let k = 0; k < todo.length; k += 8) {
    await Promise.all(todo.slice(k, k + 8).map(async (i) => {
      const it = items[i]!;
      const r = await sendEmail({
        to: it.to, subject: it.subject, churchId,
        html: `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.55;color:#1c1a16"><p>${textToHtml(it.text)}</p>${footer}</div>`,
        ...(it.replyTo ? { replyTo: it.replyTo } : {}),
      }).catch(() => ({ ok: false, error: "The email could not be sent." }) as { ok: boolean; error?: string });
      ok[i] = !!r.ok;
      if (!r.ok) errors[i] = r.error ?? "The email could not be sent.";
    }));
  }
  const sent = ok.filter(Boolean).length;

  // A church that keeps hitting its limit gets one record a day for it, not one every time an automation tries again.
  const quiet = todo.length === 0 && limited && !(await sentByPerson(churchId)) && (await alreadyBlockedToday(churchId, opts.label));
  const logId = quiet ? null : await logSmsSend({
    churchId, label: opts.label, body: items.find((it) => it.to)?.text ?? items[0]?.text ?? "", segments: 1, recipients: items.length,
    sent, credits: 0, senderName: churchName, carrier: "email", costGhs: 0,
    results: items.map((it, i) => ({ to: it.to || "no email on file", ok: ok[i]!, ...(errors[i] ? { error: errors[i] } : {}) })),
  });
  return { sent, ok, errors, limited, why, logId };
}

/**
 * The email stand-in for sendChurchSms, used while a church outside Ghana has SMS paused. The people to write to are
 * found from the phone numbers the automation already has, by matching them to the church's members and team.
 * Nothing is charged. When a limit is reached it says `insufficient`, so an automation stops trying instead of looping.
 */
export async function emailInsteadOfSms(
  churchId: string, churchName: string, recipients: string[], messageAt: (i: number) => string, note?: string,
): Promise<ChurchSmsResult> {
  // An automation asks once per person, so a church's address book is read once a minute, not once per message.
  const byPhone = await ttlCached(`member-email-contacts:${churchId}`, 60_000, async () => {
    const [people, users] = await Promise.all([
      db.person.findMany({ where: { churchId, phone: { not: null }, email: { not: null } }, select: { phone: true, email: true } }),
      db.user.findMany({ where: { churchId, phone: { not: null } }, select: { phone: true, email: true } }),
    ]);
    const map = new Map<string, string>();
    for (const c of [...people, ...users]) {
      const key = last9(c.phone);
      if (key.length >= 7 && c.email?.includes("@") && !map.has(key)) map.set(key, c.email);
    }
    return map;
  });
  const r = await sendMemberEmails({
    churchId, churchName, label: note,
    items: recipients.map((phone, i) => ({ to: byPhone.get(last9(phone)) ?? "", subject: `Message from ${churchName}`, text: messageAt(i) })),
  });
  return {
    ok: r.sent > 0, sent: r.sent, cost: 0, balance: await getSmsBalance(churchId),
    ...(r.sent === 0 && r.limited ? { insufficient: true } : {}),
    results: recipients.map((to, i) => ({ to, ok: r.ok[i]!, ...(r.errors[i] ? { error: r.errors[i] } : {}) })),
    logId: r.logId,
  };
}
