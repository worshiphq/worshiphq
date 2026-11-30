import "server-only";
import { db } from "@/lib/db";
import { ttlCached, ttlInvalidate } from "@/lib/ttl-cache";
import { nav } from "@/config/nav";

/**
 * A church's own names for things (Max): menu items and the word used for members who have stopped coming.
 * Display only: nothing is stored under these names, so renaming can never break a feature. Kept in SiteContent so
 * no table change is needed.
 */
export type ChurchLabels = { nav: Record<string, string>; away: string | null };
export const EMPTY_LABELS: ChurchLabels = { nav: {}, away: null };
export const MAX_LABEL = 30;

const key = (churchId: string) => `labels:${churchId}`;

const navHrefs = () => new Set(nav.flatMap((s) => s.items.map((i) => i.href)));
const clean = (v: unknown, max: number) => String(v ?? "").replace(/[\u0000-\u001f<>]/g, "").replace(/\s+/g, " ").trim().slice(0, max);

function parse(raw: unknown): ChurchLabels {
  const o = (raw && typeof raw === "object" ? raw : {}) as { nav?: Record<string, unknown>; away?: unknown };
  const hrefs = navHrefs();
  const out: Record<string, string> = {};
  for (const [href, v] of Object.entries(o.nav ?? {})) {
    const label = clean(v, MAX_LABEL);
    if (hrefs.has(href) && label) out[href] = label;
  }
  return { nav: out, away: clean(o.away, 20) || null };
}

export function getChurchLabels(churchId: string): Promise<ChurchLabels> {
  return ttlCached(key(churchId), 60_000, async () => {
    try {
      const row = await db.siteContent.findUnique({ where: { key: key(churchId) } });
      return parse(row?.value);
    } catch {
      return EMPTY_LABELS;
    }
  });
}

/** Saves only names that differ from the standard ones. Returns what was kept. */
export async function saveChurchLabels(churchId: string, input: { nav?: Record<string, string>; away?: string }): Promise<ChurchLabels> {
  const defaults = new Map(nav.flatMap((s) => s.items.map((i) => [i.href, i.label] as const)));
  const parsed = parse(input);
  for (const [href, label] of Object.entries(parsed.nav)) if (label.toLowerCase() === defaults.get(href)?.toLowerCase()) delete parsed.nav[href];
  if (parsed.away && parsed.away.toLowerCase() === "away") parsed.away = null;
  const value = { nav: parsed.nav, away: parsed.away };
  await db.siteContent.upsert({ where: { key: key(churchId) }, update: { value }, create: { key: key(churchId), value } });
  ttlInvalidate(key(churchId));
  return parsed;
}
