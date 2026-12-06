import "server-only";
import { db } from "@/lib/db";
import { ttlCached, ttlInvalidate } from "@/lib/ttl-cache";

/**
 * Carrier failover is OFF by default: a church's SMS only reroutes to the backup carrier (e.g. Hubtel -> Nalo) after
 * SuperAdmin switches this on. So a carrier running dry never silently reroutes everyone - an admin approves it first.
 * (WorshipHQ's own texts, like sign-in codes, always try the other carrier, so nobody is locked out.)
 */
const KEY = "sms-failover";

export function getFailoverOn(): Promise<boolean> {
  return ttlCached(KEY, 30_000, async () => {
    try {
      const r = await db.siteContent.findUnique({ where: { key: KEY } });
      return (r?.value as { on?: boolean } | null)?.on === true;
    } catch {
      return false;
    }
  });
}

export async function setFailoverOn(on: boolean) {
  await db.siteContent.upsert({ where: { key: KEY }, update: { value: { on } }, create: { key: KEY, value: { on } } });
  ttlInvalidate(KEY);
}

/**
 * Tell the owner, at most once a day, that a carrier reported it is out of funds and texts are being held - so they can
 * top it up, or switch the backup on in SuperAdmin. Never throws; fire and forget from the send path.
 */
export async function alertCarrierDown(detail: string) {
  const dayKey = "sms-failover-alert-day";
  try {
    const today = new Date().toISOString().slice(0, 10);
    const last = await db.siteContent.findUnique({ where: { key: dayKey } });
    if ((last?.value as { day?: string } | null)?.day === today) return;
    await db.siteContent.upsert({ where: { key: dayKey }, update: { value: { day: today } }, create: { key: dayKey, value: { day: today } } });
    const { ownerAlertRecipients } = await import("@/lib/billing/owner-alert");
    const { sendEmail } = await import("@/lib/integrations/email");
    const to = ownerAlertRecipients();
    if (!to.length) return;
    await sendEmail({
      to,
      subject: "SMS held: a carrier says its account is empty",
      html: `<div style="font-family:system-ui,sans-serif;max-width:520px;margin:0 auto"><h2 style="color:#b45309">Texts are not going out</h2><p>A carrier refused with: <b>${detail.replace(/</g, "&lt;").slice(0, 160)}</b></p><p>Top up that carrier, or switch on the <b>backup carrier</b> in SuperAdmin &rsaquo; SMS records so church texts reroute automatically.</p></div>`,
    });
  } catch { /* an alert must never stop a send */ }
}
