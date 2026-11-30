import "server-only";
import { db } from "@/lib/db";
import { ttlCached, ttlInvalidate } from "@/lib/ttl-cache";

/**
 * The WorshipHQ Live panel on the right of the church dashboard: short muted videos of WorshipHQ Live in use, with a
 * button. SuperAdmin › Live panel turns it on, sets its dates and uploads the videos. Kept in SiteContent (`live-ad`).
 */
export type LiveAdVideo = { id: string; url: string; title: string };
export type LiveAd = {
  on: boolean;
  /** Whole days, Ghana time. No end = until switched off. */
  start: string;
  end: string | null;
  title: string;
  text: string;
  button: string;
  link: string;
  videos: LiveAdVideo[];
};

export const DEFAULT_LIVE_AD: LiveAd = {
  on: false,
  start: "2026-12-01",
  end: "2027-04-04",
  title: "WorshipHQ Live",
  text: "Songs, Bible verses and sermon notes on your church screen, with a voice assistant that finds verses as they are preached.",
  button: "Download free",
  link: "/live",
  videos: [],
};

const KEY = "live-ad";

const str = (v: unknown, d: string, max = 300) => (typeof v === "string" ? v.trim().slice(0, max) : d);
const day = (v: unknown, d: string | null) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : d);

export function normalizeLiveAd(raw: unknown): LiveAd {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const d = DEFAULT_LIVE_AD;
  const videos = Array.isArray(r.videos)
    ? (r.videos as Record<string, unknown>[])
        .filter((v) => v && typeof v.url === "string" && /^(https:\/\/|\/)/.test(v.url as string))
        .map((v) => ({ id: str(v.id, String(Math.random()).slice(2, 10), 60), url: str(v.url, "", 500), title: str(v.title, "", 80) }))
        .slice(0, 8)
    : d.videos;
  const link = str(r.link, d.link, 300);
  return {
    on: r.on === true,
    start: day(r.start, d.start)!,
    end: "end" in r ? day(r.end, null) : d.end,
    title: str(r.title, d.title, 60) || d.title,
    text: str(r.text, d.text, 220),
    button: str(r.button, d.button, 30) || d.button,
    // Only our own pages or https links.
    link: /^(\/|https:\/\/)/.test(link) ? link : d.link,
    videos,
  };
}

export async function getLiveAd(): Promise<LiveAd> {
  return ttlCached(KEY, 60_000, async () => normalizeLiveAd((await db.siteContent.findUnique({ where: { key: KEY } }))?.value));
}

export async function saveLiveAd(ad: LiveAd) {
  const value = normalizeLiveAd(ad) as unknown as object;
  await db.siteContent.upsert({ where: { key: KEY }, update: { value }, create: { key: KEY, value } });
  ttlInvalidate(KEY);
}

/** Is the panel showing today? With no videos uploaded it plays the built-in animated promo. */
export function liveAdRunning(ad: LiveAd, now = new Date()): boolean {
  if (!ad.on) return false;
  if (now.getTime() < new Date(`${ad.start}T00:00:00Z`).getTime()) return false;
  return !ad.end || now.getTime() <= new Date(`${ad.end}T23:59:59.999Z`).getTime();
}
