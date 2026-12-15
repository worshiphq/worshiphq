// The device side of alerts: remembering this browser, and forgetting it on sign out.
import "server-only";
import { cookies, headers } from "next/headers";
import { db } from "@/lib/db";
import type { Session } from "@/lib/permissions";
import { deviceName, validEndpoint } from "./push-kinds";

const COOKIE = "whq_push"; // which saved device this browser is, so signing out can forget it
const MAX_DEVICES = 12;

export interface DeviceInput { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } }

export async function thisDeviceId(): Promise<string | null> {
  return (await cookies()).get(COOKIE)?.value ?? null;
}

/** Save this browser for the signed-in person. A shared computer belongs to whoever signed in last. */
export async function saveDevice(session: Session, sub: DeviceInput): Promise<boolean> {
  if (session.isDemo || session.impersonating) return false;
  const p256dh = sub?.keys?.p256dh, auth = sub?.keys?.auth;
  if (!validEndpoint(sub?.endpoint) || typeof p256dh !== "string" || typeof auth !== "string" || !/^[\w-]{80,100}=*$/.test(p256dh) || !/^[\w-]{20,30}=*$/.test(auth)) return false;
  const data = { userId: session.userId, churchId: session.churchId, p256dh, auth, device: deviceName((await headers()).get("user-agent") ?? ""), failures: 0 };
  const row = await db.pushSubscription.upsert({ where: { endpoint: sub.endpoint }, create: { endpoint: sub.endpoint, ...data }, update: data, select: { id: true } });
  const extra = await db.pushSubscription.findMany({ where: { userId: session.userId, id: { not: row.id } }, orderBy: { createdAt: "desc" }, skip: MAX_DEVICES - 1, select: { id: true } });
  if (extra.length) await db.pushSubscription.deleteMany({ where: { id: { in: extra.map((e) => e.id) } } });
  (await cookies()).set(COOKIE, row.id, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge: 400 * 86400 });
  return true;
}

/** Forget this browser (sign out, or alerts switched off here). */
export async function forgetThisDevice() {
  try {
    const store = await cookies();
    const id = store.get(COOKIE)?.value;
    if (!id) return;
    await db.pushSubscription.deleteMany({ where: { id } });
    store.delete(COOKIE);
  } catch { /* never block signing out */ }
}
