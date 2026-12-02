import type { ServiceItem, Slide } from "../types";
import { makeSong, rtfToText } from "./song-import";
import { buildSongSlides, songToServiceItem } from "./song-slides";
import { DEFAULT_TEMPLATES, applyTemplate } from "./slide-templates";
import { parseReference } from "./scripture-ref";
import { buildPassage } from "./show-passage";
import { defaultMediaOptions, mediaToServiceItem, presentationToServiceItem } from "./media-slides";
import { useSongStore } from "../stores/song-store";
import { useMediaStore } from "../stores/media-store";

/** What the app reads from an EasyWorship 6/7 schedule (.ewsx). */
interface EwsFile { kind: "image" | "video" | "audio" | "powerpoint"; name: string; path: string | null }
interface EwsSlide { title: string; texts: string[]; media: EwsFile[]; background: EwsFile | null }
interface EwsItem { title: string; kind: number; author: string; copyright: string; slides: EwsSlide[]; powerpoint: EwsFile | null }
export interface EwsSchedule { name: string; items: EwsItem[] }

const norm = (s: string) => s.toLowerCase().replace(/\(.*?\)|\[.*?\]/g, "").replace(/[^a-z0-9]+/g, " ").trim();

/** The words of a slide, as plain lines. */
const words = (s: EwsSlide) => s.texts.map((t) => rtfToText(t)).filter((t) => t.trim()).join("\n");

/** Slides from EasyWorship's own words (a song not in the library, or a passage this Bible doesn't have). */
function textSlides(item: EwsItem, type: "song" | "scripture" | "custom", bg: Map<string, string>): Slide[] {
  const template = DEFAULT_TEMPLATES.find((t) => t.id === "midnight-blue") ?? DEFAULT_TEMPLATES[0];
  const out: Slide[] = [];
  for (const s of item.slides) {
    const text = words(s);
    if (!text) continue;
    const slide = applyTemplate(template, type === "scripture" ? { primaryText: text, metadata: item.title } : { primaryText: text });
    slide.type = type;
    if (s.title) slide.label = s.title;
    const b = s.background?.path && bg.get(s.background.path);
    if (b) slide.background = { kind: s.background!.kind === "video" ? "video" : "image", value: b };
    out.push(slide);
  }
  return out;
}

/** Copies the pictures and videos the schedule uses into Pictures & videos (once each). Path in the schedule → our copy. */
async function bringMedia(files: EwsFile[]): Promise<Map<string, string>> {
  const paths = [...new Set(files.filter((f) => f.path && f.kind !== "powerpoint").map((f) => f.path!))];
  const map = new Map<string, string>();
  if (!paths.length) return map;
  const added = await useMediaStore.getState().importPaths(paths, "easyworship");
  // importPaths keeps the order of the files it could use.
  const usable = paths.filter((p) => /\.(jpe?g|png|gif|webp|bmp|mp4|m4v|webm|mov|ogv|mp3|wav|m4a|aac|ogg|oga|flac|wma)$/i.test(p));
  usable.forEach((p, i) => { if (added[i]) map.set(p, added[i].path); });
  return map;
}

export interface EwsResult { items: ServiceItem[]; missing: string[] }

/** Turns an EasyWorship schedule into WorshipHQ schedule items, in the same order. */
export async function convertEasyWorshipSchedule(s: EwsSchedule): Promise<EwsResult> {
  const missing: string[] = [];
  const all = s.items.flatMap((i) => i.slides.flatMap((sl) => [...sl.media, ...(sl.background ? [sl.background] : [])]));
  for (const f of all) if (!f.path && f.name && !missing.includes(f.name)) missing.push(f.name);
  const copies = await bringMedia(all);
  const media = () => useMediaStore.getState().items;
  const songs = useSongStore.getState().songs;
  const items: ServiceItem[] = [];

  for (const it of s.items) {
    const title = it.title || "Untitled";
    // A PowerPoint: turned into slides the same way as Pictures & videos › Presentations.
    if (it.powerpoint) {
      if (!it.powerpoint.path) { if (!missing.includes(it.powerpoint.name)) missing.push(it.powerpoint.name); continue; }
      const p = await useMediaStore.getState().importPresentation(it.powerpoint.path);
      if (p) items.push({ ...presentationToServiceItem(p), title });
      continue;
    }
    const hasWords = it.slides.some((sl) => words(sl));
    // Pictures and videos with no words: one media item.
    if (!hasWords) {
      const slides = it.slides.flatMap((sl) => [...sl.media, ...(sl.background ? [sl.background] : [])])
        .map((f) => f.path && copies.get(f.path)).filter(Boolean)
        .map((p) => media().find((m) => m.path === p)).filter((m): m is NonNullable<typeof m> => !!m)
        .flatMap((m) => mediaToServiceItem(m, defaultMediaOptions(m)).slides ?? []);
      if (slides.length) items.push({ id: crypto.randomUUID(), type: "media", title, subtitle: slides.length > 1 ? `${slides.length} pictures & videos` : (slides[0].media?.kind === "video" ? "Video" : "Picture"), order: 0, slides });
      continue;
    }
    // A Bible passage: shown from the Bible chosen here, so Next verse and the second version work as usual.
    const ref = parseReference(title.replace(/\(.*?\)|\[.*?\]/g, "").trim());
    if (ref) {
      const p = await buildPassage(ref).catch(() => null);
      if (p) { items.push({ id: crypto.randomUUID(), type: "scripture", title: p.label, order: 0, slides: p.slides, data: { book: ref.book, chapter: ref.chapter, verseStart: p.start, verseEnd: p.end } }); continue; }
      const slides = textSlides(it, "scripture", copies);
      if (slides.length) items.push({ id: crypto.randomUUID(), type: "scripture", title, order: 0, slides });
      continue;
    }
    // A song: the copy in the Songs library when there is one (same name), else EasyWorship's own words,
    // split into slides the usual way (Verse 1, Chorus…) from the EasyWorship text.
    const song = songs.find((x) => norm(x.title) === norm(title));
    if (song) { items.push(songToServiceItem(song)); continue; }
    const songText = it.slides.map(words).filter((t) => t.trim()).join("\n\n");
    if (songText.trim()) {
      const built = makeSong(title, it.author || "", songText);
      const slides = buildSongSlides(built);
      if (slides.length) items.push({ id: crypto.randomUUID(), type: "song", title, subtitle: it.author || undefined, order: 0, slides });
    }
  }
  return { items, missing };
}
