"use server";

// Alerts on this phone or computer: turning them on and off, what to hear about, and a test.

import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { requireSession } from "@/lib/auth";
import { forgetThisDevice, saveDevice, thisDeviceId, type DeviceInput } from "@/lib/notify/push-device";
import { sendToUsers } from "@/lib/notify/push";
import { isPushKind } from "@/lib/notify/push-kinds";

type Result = { ok: true } | { ok: false; error: string };

export async function turnOnAlerts(sub: DeviceInput): Promise<Result> {
  const s = await requireSession();
  const ok = await saveDevice(s, sub);
  if (ok) revalidatePath("/app/account");
  return ok ? { ok } : { ok, error: "This browser could not be saved for alerts. Please try again." };
}

export async function turnOffAlertsHere(): Promise<Result> {
  await requireSession();
  await forgetThisDevice();
  revalidatePath("/app/account");
  return { ok: true };
}

export async function removeAlertDevice(id: string): Promise<Result> {
  const s = await requireSession();
  await db.pushSubscription.deleteMany({ where: { id: String(id), userId: s.userId } });
  revalidatePath("/app/account");
  return { ok: true };
}

export async function setAlertKind(kind: string, on: boolean): Promise<Result> {
  const s = await requireSession();
  if (s.isDemo || s.impersonating || !isPushKind(kind)) return { ok: false, error: "Not available here." };
  const now = (await db.notificationPref.findUnique({ where: { userId: s.userId }, select: { muted: true } }))?.muted ?? [];
  const muted = on ? now.filter((k) => k !== kind) : [...new Set([...now, kind])];
  await db.notificationPref.upsert({ where: { userId: s.userId }, create: { userId: s.userId, muted }, update: { muted } });
  return { ok: true };
}

export async function sendTestAlert(): Promise<Result> {
  const s = await requireSession();
  const id = await thisDeviceId();
  const row = id ? await db.pushSubscription.findFirst({ where: { id, userId: s.userId }, select: { id: true, lastSentAt: true } }) : null;
  if (!row) return { ok: false, error: "Turn on alerts on this device first." };
  if (row.lastSentAt && Date.now() - row.lastSentAt.getTime() < 5000) return { ok: false, error: "One was just sent. Give it a few seconds." };
  const r = await sendToUsers([s.userId], { kind: "account", title: "It works!", body: `${s.churchName} alerts will show up here like this.`, url: "/app/account" }, { subscriptionId: row.id });
  return r.sent ? { ok: true } : { ok: false, error: "The test did not go through. Turn alerts off and on again here, then retry." };
}
