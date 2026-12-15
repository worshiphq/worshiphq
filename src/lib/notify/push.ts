// Phone and computer alerts (Web Push). Works in Chrome, Edge, Firefox, Samsung Internet and Safari, and on iPhone and iPad
// once WorshipHQ is on the Home Screen. Never throws and never holds up the action that caused the alert.
import "server-only";
import { createECDH } from "node:crypto";
import { after } from "next/server";
import webpush from "web-push";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { resolveAccess } from "@/lib/access-resolve";
import type { Role } from "@/lib/demo/data";
import { hears, type PushKind } from "./push-kinds";

/** The public half is worked out from the private one, so the two can never be mismatched in the host's settings. */
let publicKey: string | null | undefined;
export function pushPublicKey(): string | null {
  if (publicKey !== undefined) return publicKey;
  try {
    const raw = Buffer.from(env.VAPID_PRIVATE_KEY ?? "", "base64url");
    if (raw.length !== 32) return (publicKey = null);
    const e = createECDH("prime256v1");
    e.setPrivateKey(raw);
    publicKey = e.getPublicKey("base64url");
  } catch { publicKey = null; }
  return publicKey;
}

export interface PushMessage {
  kind: PushKind;
  title: string;
  body: string;
  /** Where a tap goes, inside the app ("/app/people"). */
  url: string;
  /** The exact section the alert is about, when the kind covers several. */
  section?: string;
  /** Only these team members, whatever their role (a follow-up given to them). */
  userIds?: string[];
  /** The person whose own action caused it. */
  exceptUserId?: string | null;
}

/** Who in this church should hear it, after their role and their own switches. */
export async function pushAudience(churchId: string, m: Pick<PushMessage, "kind" | "section" | "userIds" | "exceptUserId">): Promise<string[]> {
  const church = await db.church.findUnique({ where: { id: churchId }, select: { isDemo: true, suspended: true, rolePermissions: true } });
  if (!church || church.isDemo || church.suspended) return [];
  const users = await db.user.findMany({
    where: { churchId, pushSubscriptions: { some: {} }, ...(m.userIds ? { id: { in: m.userIds } } : { staffPortalOnly: false, budgetDepartmentId: null }) },
    select: {
      id: true, role: true, payrollAccess: true, notificationPref: { select: { muted: true } },
      customRole: { select: { sections: true, manageSections: true, manageSplit: true, canDelete: true } },
    },
  });
  return users.filter((u) => {
    if (u.id === m.exceptUserId || u.notificationPref?.muted.includes(m.kind)) return false;
    if (m.userIds) return true;
    const access = resolveAccess({ role: u.role as Role, customRole: u.customRole, churchOverrides: (church.rolePermissions as Record<string, unknown> | null) ?? {}, payrollAccess: u.payrollAccess, isOwner: u.role === "Owner" });
    return hears(m.kind, { role: u.role, custom: !!u.customRole, access }, m.section);
  }).map((u) => u.id);
}

const cut = (s: string, n: number) => { const t = s.replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

/** Send to every device of these people. Returns how many devices took it. */
export async function sendToUsers(userIds: string[], m: Pick<PushMessage, "title" | "body" | "url" | "kind">, only?: { subscriptionId: string }): Promise<{ sent: number; devices: number }> {
  const key = pushPublicKey();
  if (!key || !userIds.length) return { sent: 0, devices: 0 };
  const subs = await db.pushSubscription.findMany({ where: { userId: { in: userIds }, ...(only ? { id: only.subscriptionId } : {}) }, take: 500 });
  const payload = JSON.stringify({ title: cut(m.title, 80), body: cut(m.body, 180), url: m.url, tag: m.kind });
  const good: string[] = [], gone: string[] = [], failed: string[] = [];
  const queue = [...subs];
  await Promise.all(Array.from({ length: Math.min(20, queue.length) }, async () => {
    for (let s = queue.pop(); s; s = queue.pop()) {
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, {
          TTL: 24 * 3600, urgency: "high", timeout: 8000,
          vapidDetails: { subject: env.VAPID_SUBJECT, publicKey: key, privateKey: env.VAPID_PRIVATE_KEY! },
        });
        good.push(s.id);
      } catch (e) {
        const code = (e as { statusCode?: number }).statusCode;
        if (code === 404 || code === 410) gone.push(s.id); // the person removed the app or turned alerts off
        else { failed.push(s.id); console.error("[push] not delivered:", code ?? (e as Error).message); }
      }
    }
  }));
  if (good.length) await db.pushSubscription.updateMany({ where: { id: { in: good } }, data: { lastSentAt: new Date(), failures: 0 } });
  if (gone.length) await db.pushSubscription.deleteMany({ where: { id: { in: gone } } });
  if (failed.length) await db.pushSubscription.updateMany({ where: { id: { in: failed } }, data: { failures: { increment: 1 } } });
  return { sent: good.length, devices: subs.length };
}

/** Alert the right people in a church. Runs after the response has gone, so nobody waits for it. */
export async function pushToTeam(churchId: string, m: PushMessage): Promise<void> {
  if (!pushPublicKey()) return;
  const run = async () => {
    try { await sendToUsers(await pushAudience(churchId, m), m); } catch (e) { console.error("[push]", (e as Error).message); }
  };
  try { after(run); } catch { await run(); } // outside a request (a script) there is no "after"
}

/** Signed out everywhere (new password, access removed): those devices stop getting church news too. */
export async function forgetDevices(userId: string, keepId?: string | null) {
  await db.pushSubscription.deleteMany({ where: { userId, ...(keepId ? { id: { not: keepId } } : {}) } }).catch(() => {});
}
