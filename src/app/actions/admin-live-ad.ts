"use server";

import crypto from "node:crypto";
import { revalidatePath } from "next/cache";
import { requireSuperAdmin } from "@/lib/auth";
import { logAdminAction } from "@/lib/admin-audit";
import { env } from "@/lib/env";
import { getLiveAd, saveLiveAd, normalizeLiveAd, type LiveAd } from "@/lib/live-ad";
import { r2Ready, signedPutUrl, deleteObject } from "@/lib/storage";

type Result = { ok: true } | { ok: false; error: string };

const TYPES: Record<string, string> = { "video/mp4": "mp4", "video/webm": "webm" };
const MAX_BYTES = 40 * 1024 * 1024;

/** Save the panel's switch, dates, words and the order of its videos. */
export async function saveLiveAdSettings(ad: LiveAd): Promise<Result> {
  await requireSuperAdmin();
  await logAdminAction("saveLiveAd", { on: ad.on, start: ad.start, end: ad.end, videos: ad.videos.length });
  await saveLiveAd(normalizeLiveAd(ad));
  revalidatePath("/app", "layout");
  revalidatePath("/admin/live-ad");
  return { ok: true };
}

/** A link the SuperAdmin's browser uploads one video to, straight to storage. */
export async function startLiveAdUpload(contentType: string, bytes: number): Promise<({ ok: true; url: string; key: string; publicUrl: string; contentType: string }) | { ok: false; error: string }> {
  await requireSuperAdmin();
  const type = contentType.toLowerCase();
  const ext = TYPES[type];
  if (!ext) return { ok: false, error: "Upload an MP4 or WebM video." };
  if (!(bytes > 0) || bytes > MAX_BYTES) return { ok: false, error: "Keep each video under 40 MB (10 to 20 seconds is best)." };
  if (!r2Ready || !env.R2_PUBLIC_URL) return { ok: false, error: "File storage is not set up where this is running." };
  const key = `live-ad/${Date.now()}-${crypto.randomBytes(8).toString("hex")}.${ext}`;
  return { ok: true, url: await signedPutUrl(key, type), key, publicUrl: `${env.R2_PUBLIC_URL.replace(/\/$/, "")}/${key}`, contentType: type };
}

/** After the upload: add the video to the panel. */
export async function addLiveAdVideo(publicUrl: string, title: string): Promise<Result> {
  await requireSuperAdmin();
  const base = (env.R2_PUBLIC_URL ?? "").replace(/\/$/, "");
  if (!base || !publicUrl.startsWith(`${base}/live-ad/`)) return { ok: false, error: "That video was not uploaded here." };
  const ad = await getLiveAd();
  if (ad.videos.length >= 8) return { ok: false, error: "Up to 8 videos. Remove one first." };
  await saveLiveAd({ ...ad, videos: [...ad.videos, { id: crypto.randomBytes(6).toString("hex"), url: publicUrl, title: title.trim().slice(0, 80) }] });
  await logAdminAction("addLiveAdVideo", { publicUrl });
  revalidatePath("/app", "layout");
  revalidatePath("/admin/live-ad");
  return { ok: true };
}

/** Take a video off the panel, and delete the file if it was uploaded here. */
export async function removeLiveAdVideo(id: string): Promise<Result> {
  await requireSuperAdmin();
  const ad = await getLiveAd();
  const v = ad.videos.find((x) => x.id === id);
  if (!v) return { ok: false, error: "Video not found." };
  await saveLiveAd({ ...ad, videos: ad.videos.filter((x) => x.id !== id) });
  const base = (env.R2_PUBLIC_URL ?? "").replace(/\/$/, "");
  if (base && v.url.startsWith(`${base}/live-ad/`)) await deleteObject(v.url.slice(base.length + 1)).catch(() => {});
  await logAdminAction("removeLiveAdVideo", { url: v.url });
  revalidatePath("/app", "layout");
  revalidatePath("/admin/live-ad");
  return { ok: true };
}
