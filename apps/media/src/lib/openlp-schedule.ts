import type { ImpFile, ImpItem, ImpSchedule } from "./schedule-import";

/** An OpenLP service (.osz/.oszl): a JSON array (service_data.osj) of items, with media packed alongside. */

const baseName = (p: string) => p.split(/[\\/]/).pop() ?? p;
const isAbs = (p?: unknown) => typeof p === "string" && /^(?:[a-z]:[\\/]|\/|\\\\)/i.test(p);
const PPT = /\.(pptx?|ppsx?|pps|pdf)$/i;
const VIDEO = /\.(mp4|m4v|mov|webm|ogv|avi|wmv|mkv|mpe?g)$/i;
const AUDIO = /\.(mp3|wav|m4a|aac|ogg|oga|flac|wma)$/i;

/** OpenLP verse tags: "v1" → "Verse 1", "c" → "Chorus", "b2" → "Bridge 2". */
const TAG: Record<string, string> = { v: "Verse", c: "Chorus", b: "Bridge", p: "Pre-chorus", t: "Tag", e: "Ending", i: "Intro", o: "Outro" };
function tagLabel(raw: string): string {
  const m = String(raw ?? "").trim().match(/^([a-z])\s*(\d*)/i);
  if (!m || !TAG[m[1].toLowerCase()]) return "";
  return `${TAG[m[1].toLowerCase()]}${m[2] ? ` ${m[2]}` : ""}`;
}

/** Song words with [Verse 1]/[Chorus] headings, so they split into the right slides. */
function songWords(data: any[]): string {
  return data
    .map((d) => {
      const text = String(d?.raw_slide ?? "").replace(/\r\n/g, "\n").trim();
      if (!text) return "";
      const label = tagLabel(d?.verseTag);
      return label ? `[${label}]\n${text}` : text;
    })
    .filter(Boolean)
    .join("\n\n");
}

export function openLpSchedule(name: string, osj: string, files: { name: string; path: string }[]): ImpSchedule {
  let arr: unknown;
  try { arr = JSON.parse(osj.replace(/^﻿/, "")); } catch { arr = []; }
  const byHash = new Map<string, string>();
  const byBase = new Map<string, string>();
  for (const f of files) {
    const b = baseName(f.name).toLowerCase();
    byBase.set(b, f.path);
    byHash.set(b.replace(/\.[^.]+$/, ""), f.path);
  }
  const fileFor = (packedHint: string, abs: unknown[]): string | null => {
    const hint = baseName(packedHint).toLowerCase();
    if (hint && byBase.has(hint)) return byBase.get(hint)!;
    const hash = hint.replace(/\.[^.]+$/, "");
    if (hash && byHash.has(hash)) return byHash.get(hash)!;
    for (const a of abs) if (isAbs(a)) return String(a);
    return null;
  };

  const resolveImage = (d: any): ImpFile | null => {
    const nm = baseName(String(d?.title ?? d?.image ?? d?.path ?? ""));
    if (!nm) return null;
    const packed = `${String(d?.file_hash ?? "")}.${(/\.([a-z0-9]+)$/i.exec(nm)?.[1] ?? "")}`;
    const path = fileFor(d?.file_hash ? packed : nm, [d?.path, d?.image]);
    return { kind: VIDEO.test(nm) ? "video" : "image", name: nm, path };
  };
  const resolveCommand = (d: any, h: any): ImpFile | null => {
    const nm = baseName(String(d?.title ?? h?.stored_filename ?? d?.path ?? ""));
    if (!nm) return null;
    const kind: ImpFile["kind"] = PPT.test(nm) ? "powerpoint" : VIDEO.test(nm) ? "video" : AUDIO.test(nm) ? "audio" : "image";
    const path = fileFor(String(h?.stored_filename ?? ""), [d?.path, d?.image]);
    return { kind, name: nm, path };
  };

  const items: ImpItem[] = [];
  for (const el of Array.isArray(arr) ? arr : []) {
    const si = (el as any)?.serviceitem;
    if (!si) continue;
    const h = si.header ?? {};
    const data: any[] = Array.isArray(si.data) ? si.data : [];
    const plugin = String(h.name ?? h.plugin ?? "").toLowerCase();
    const title = String(h.title ?? "").trim() || "Untitled";
    try {
      if (plugin === "songs") {
        items.push({ title, kind: "song", songName: title, words: songWords(data) });
      } else if (plugin === "bibles") {
        items.push({ title, kind: "scripture", textSlides: data.map((d) => ({ label: tagLabel(d?.verseTag), text: String(d?.raw_slide ?? "") })) });
      } else if (plugin === "custom") {
        items.push({ title, kind: "custom", textSlides: data.map((d) => ({ label: tagLabel(d?.verseTag), text: String(d?.raw_slide ?? "") })) });
      } else if (plugin === "images") {
        const media = data.map(resolveImage).filter((f): f is ImpFile => !!f);
        if (media.length) items.push({ title, kind: "media", media });
      } else if (plugin === "presentations") {
        const f = resolveCommand(data[0] ?? {}, h);
        if (f?.kind === "powerpoint") items.push({ title, kind: "media", powerpoint: f });
        else if (f) items.push({ title, kind: "media", media: [f] });
      } else if (plugin === "media") {
        const f = resolveCommand(data[0] ?? {}, h);
        if (f) items.push({ title, kind: "media", media: [f] });
      } else {
        const words = songWords(data);
        if (words.trim()) items.push({ title, kind: "custom", textSlides: data.map((d) => ({ text: String(d?.raw_slide ?? "") })) });
      }
    } catch { /* skip an item we can't read */ }
  }
  return { from: "OpenLP", name, items };
}
