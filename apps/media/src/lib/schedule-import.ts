import type { ServiceItem, Slide, Song } from "../types";
import { makeSong } from "./song-import";
import { buildSongSlides, songToServiceItem } from "./song-slides";
import { DEFAULT_TEMPLATES, applyTemplate } from "./slide-templates";
import { parseReference } from "./scripture-ref";
import { buildPassage } from "./show-passage";
import { defaultMediaOptions, mediaToServiceItem, presentationToServiceItem } from "./media-slides";
import { useSongStore } from "../stores/song-store";
import { useMediaStore } from "../stores/media-store";

/**
 * A shared way to bring a service in from other church software (OpenLP, OpenSong, FreeShow,
 * ProPresenter). Each reader turns its own file into this plain shape; this module turns that into
 * WorshipHQ schedule items, reusing songs and Bibles that are already here and only copying in new
 * pictures and videos when the person allows it. (EasyWorship has its own, older reader.)
 */

/** A picture, video, sound or PowerPoint the service uses. `path` is null when it can't be found. */
export interface ImpFile {
  kind: "image" | "video" | "audio" | "powerpoint";
  name: string;
  path: string | null;
}

export interface ImpItem {
  title: string;
  /** "auto" = work it out from the title and whether it has words. */
  kind: "song" | "scripture" | "custom" | "media" | "auto";
  author?: string;
  /** Whole song/custom text; split into slides the usual way (Verse 1, Chorus…). */
  words?: string;
  /** Words already split into slides (each its own slide), for custom or pre-split text. */
  textSlides?: { label?: string; text: string }[];
  /** Pictures and videos (a media item). */
  media?: ImpFile[];
  powerpoint?: ImpFile | null;
  /** Name to match against the Songs library (defaults to the title). */
  songName?: string;
  /** A song already parsed from the source file (its words and running order), when there is one. */
  song?: Song;
}

export interface ImpSchedule {
  /** Where the service came from, e.g. "OpenLP". Shown to the person. */
  from: string;
  name: string;
  items: ImpItem[];
}

export interface ImpResult {
  items: ServiceItem[];
  /** Files the service names that aren't in it or on this computer. */
  missing: string[];
  mediaReused: number;
  mediaImported: number;
  mediaSkipped: number;
}

const USABLE_MEDIA = /\.(jpe?g|png|gif|webp|bmp|mp4|m4v|webm|mov|ogv|mp3|wav|m4a|aac|ogg|oga|flac|wma)$/i;
const bareName = (p: string) => (p.split(/[\\/]/).pop() ?? p).replace(/\.[^.]+$/, "").toLowerCase();
const norm = (s: string) => s.toLowerCase().replace(/\(.*?\)|\[.*?\]/g, "").replace(/[^a-z0-9]+/g, " ").trim();

interface MediaPlan {
  reuse: Map<string, string>;
  toImport: string[];
}

function planMedia(files: ImpFile[]): MediaPlan {
  const paths = [...new Set(files.filter((f) => f.path && f.kind !== "powerpoint" && USABLE_MEDIA.test(f.path!)).map((f) => f.path!))];
  const byName = new Map(useMediaStore.getState().items.map((i) => [i.name.toLowerCase(), i]));
  const reuse = new Map<string, string>();
  const toImport: string[] = [];
  for (const p of paths) {
    const hit = byName.get(bareName(p));
    if (hit) reuse.set(p, hit.path);
    else toImport.push(p);
  }
  return { reuse, toImport };
}

async function bringMedia(plan: MediaPlan, importNew: boolean): Promise<{ map: Map<string, string>; reused: number; imported: number }> {
  const map = new Map(plan.reuse);
  let imported = 0;
  if (importNew && plan.toImport.length) {
    const added = await useMediaStore.getState().importPaths(plan.toImport, "easyworship");
    const addedByName = new Map(added.map((a) => [a.name.toLowerCase(), a.path]));
    for (const p of plan.toImport) {
      const got = addedByName.get(bareName(p));
      if (got) { map.set(p, got); imported++; }
    }
  }
  return { map, reused: plan.reuse.size, imported };
}

/** Slides from text the app has to show itself (a song not in the library, or a passage this Bible lacks). */
function textSlides(slides: { label?: string; text: string }[], type: "song" | "scripture" | "custom", metadata?: string): Slide[] {
  const template = DEFAULT_TEMPLATES.find((t) => t.id === "midnight-blue") ?? DEFAULT_TEMPLATES[0];
  const out: Slide[] = [];
  for (const s of slides) {
    const text = s.text.trim();
    if (!text) continue;
    const slide = applyTemplate(template, type === "scripture" && metadata ? { primaryText: text, metadata } : { primaryText: text });
    slide.type = type;
    if (s.label) slide.label = s.label;
    out.push(slide);
  }
  return out;
}

export async function convertSchedule(
  s: ImpSchedule,
  askImport?: (newCount: number) => Promise<boolean>,
): Promise<ImpResult> {
  const missing: string[] = [];
  const allFiles = s.items.flatMap((i) => [...(i.media ?? []), ...(i.powerpoint ? [i.powerpoint] : [])]);
  for (const f of allFiles) if (!f.path && f.name && !missing.includes(f.name)) missing.push(f.name);
  const plan = planMedia(allFiles);
  const importNew = plan.toImport.length && askImport ? await askImport(plan.toImport.length) : true;
  const { map: copies, reused, imported } = await bringMedia(plan, importNew);
  const mediaSkipped = importNew ? 0 : plan.toImport.length;
  const media = () => useMediaStore.getState().items;
  const songs = useSongStore.getState().songs;
  const items: ServiceItem[] = [];

  const asMedia = (it: ImpItem): ServiceItem | null => {
    const slides = (it.media ?? [])
      .map((f) => f.path && copies.get(f.path)).filter(Boolean)
      .map((p) => media().find((m) => m.path === p)).filter((m): m is NonNullable<typeof m> => !!m)
      .flatMap((m) => mediaToServiceItem(m, defaultMediaOptions(m)).slides ?? []);
    if (!slides.length) return null;
    return { id: crypto.randomUUID(), type: "media", title: it.title || "Pictures & videos", subtitle: slides.length > 1 ? `${slides.length} pictures & videos` : (slides[0].media?.kind === "video" ? "Video" : "Picture"), order: 0, slides };
  };

  const asSong = (it: ImpItem): ServiceItem | null => {
    // The copy in the Songs library wins (same name), so Next verse, the font and the look all match.
    const inLibrary = songs.find((x) => norm(x.title) === norm(it.songName || it.title));
    if (inLibrary) return songToServiceItem(inLibrary);
    // A song parsed from the file: use its words and running order as they were.
    if (it.song) {
      const slides = buildSongSlides(it.song);
      if (slides.length) return { id: crypto.randomUUID(), type: "song", title: it.song.title || it.title || "Untitled", subtitle: it.song.author || it.author || undefined, order: 0, slides };
    }
    const words = it.words?.trim() || (it.textSlides ?? []).map((x) => x.text.trim()).filter(Boolean).join("\n\n");
    if (!words.trim()) return null;
    const built = makeSong(it.title || "Untitled", it.author || "", words);
    const slides = buildSongSlides(built);
    if (!slides.length) return null;
    return { id: crypto.randomUUID(), type: "song", title: it.title || "Untitled", subtitle: it.author || undefined, order: 0, slides };
  };

  const asScripture = async (it: ImpItem): Promise<ServiceItem | null> => {
    const ref = parseReference(it.title.replace(/\(.*?\)|\[.*?\]/g, "").trim());
    if (ref) {
      const p = await buildPassage(ref).catch(() => null);
      if (p) return { id: crypto.randomUUID(), type: "scripture", title: p.label, order: 0, slides: p.slides, data: { book: ref.book, chapter: ref.chapter, verseStart: p.start, verseEnd: p.end } };
    }
    const slides = textSlides(it.textSlides ?? (it.words ? [{ text: it.words }] : []), "scripture", it.title);
    return slides.length ? { id: crypto.randomUUID(), type: "scripture", title: it.title, order: 0, slides } : null;
  };

  const asCustom = (it: ImpItem): ServiceItem | null => {
    const slides = textSlides(it.textSlides ?? (it.words ? [{ text: it.words }] : []), "custom");
    return slides.length ? { id: crypto.randomUUID(), type: "custom", title: it.title || "Slide", order: 0, slides } : null;
  };

  for (const it of s.items) {
    const title = it.title || "Untitled";
    if (it.powerpoint) {
      if (!it.powerpoint.path) { if (!missing.includes(it.powerpoint.name)) missing.push(it.powerpoint.name); continue; }
      const p = await useMediaStore.getState().importPresentation(it.powerpoint.path);
      if (p) items.push({ ...presentationToServiceItem(p), title });
      continue;
    }
    const hasWords = !!(it.song || it.words?.trim() || (it.textSlides ?? []).some((x) => x.text.trim()));
    const hasMedia = !!(it.media ?? []).some((f) => f.path);
    let kind = it.kind;
    if (kind === "auto") {
      kind = hasWords ? (parseReference(title.replace(/\(.*?\)|\[.*?\]/g, "").trim()) ? "scripture" : "song") : "media";
    }
    let item: ServiceItem | null = null;
    if (kind === "media" || (!hasWords && hasMedia)) item = asMedia(it);
    else if (kind === "scripture") item = await asScripture(it);
    else if (kind === "custom") item = asCustom(it);
    else item = asSong(it);
    // A text item with no library match and no words, but with pictures: fall back to media.
    if (!item && hasMedia) item = asMedia(it);
    if (item) items.push(item);
  }
  return { items, missing, mediaReused: reused, mediaImported: imported, mediaSkipped };
}
