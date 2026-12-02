"use server";

import { requireSuperAdmin } from "@/lib/auth";
import { logAdminAction } from "@/lib/admin-audit";
import { updateAudience } from "@/lib/live-update-email";
import { sendOutreach } from "@/lib/outreach/send";

export type UpdateSendResult =
  | { ok: true; sent: number; failed: number; stoppedAtLimit: boolean; total: number }
  | { ok: false; error: string };

/**
 * Emails every church whose WorshipHQ Live is behind the latest version the "update is available" message.
 * One branded email per church (to the owner, or an admin), logged in the church's communications history.
 * Stops early and reports if the email provider's daily allowance runs out.
 */
export async function sendUpdateEmails(input: { subject: string; body: string }): Promise<UpdateSendResult> {
  await requireSuperAdmin();
  const subject = input.subject.trim();
  const body = input.body.trim();
  if (!subject || !body) return { ok: false, error: "Add a subject and a message first." };

  const audience = await updateAudience();
  if (!audience.recipients.length) return { ok: false, error: "No churches are behind the latest version right now." };

  await logAdminAction("sendLiveUpdateEmails", { subject, recipients: audience.recipients.length, latest: audience.latest });

  let sent = 0;
  let failed = 0;
  let stoppedAtLimit = false;
  for (const r of audience.recipients) {
    const res = await sendOutreach({ churchId: r.churchId, userId: r.userId, channel: "email", template: "custom-email", subject, body });
    if (res.ok) sent++;
    else {
      failed++;
      if (res.error && /(limit|used up|quota|too many)/i.test(res.error)) { stoppedAtLimit = true; break; }
    }
  }
  return { ok: true, sent, failed, stoppedAtLimit, total: audience.recipients.length };
}
