import { isDesktopApp, mediaUrl } from "./media-src";

/**
 * Small cached pictures for the lists. Showing a list of pictures by loading each full-size original (and a video
 * file for each video) hammers the disk: the app slows to a crawl on an ordinary computer while the processor and
 * memory sit idle. So each picture or video is made into a small thumbnail once, kept in the media folder, and from
 * then on only that small file is read. Making them is done one at a time, gently, and only for what is on screen.
 */

const KEY = "whq-thumbs";
const MAX_EDGE = 640;
let index: Record<string, string> | null = null;
const failed = new Set<string>();
const pending = new Map<string, Promise<string | null>>();

const idx = () => (index ??= (() => { try { return JSON.parse(localStorage.getItem(KEY) ?? "{}") as Record<string, string>; } catch { return {}; } })());
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(idx())); } catch { /* ignore */ } };

/** A file on this computer (not a link, a data address or a browser-only file). */
export const isLocalFile = (p: string) => isDesktopApp() && !!p && !/^(blob:|data:|https?:|asset:)/.test(p);

/** The thumbnail's address if it has been made already. */
export function cachedThumb(path: string): string | null {
  const t = idx()[path];
  return t ? mediaUrl(t) : null;
}

export async function forgetThumb(path: string, remove = false): Promise<void> {
  const t = idx()[path];
  delete idx()[path];
  failed.delete(path);
  pending.delete(path);
  save();
  if (remove && t) {
    try { await (await import("@tauri-apps/api/core")).invoke("media_delete", { path: t }); } catch { /* already gone */ }
  }
}

const hash = (s: string) => { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); } return (h >>> 0).toString(16); };

/* One at a time, with a short rest between, so playing a video or moving slides is never held up by it. */
const queue: (() => Promise<void>)[] = [];
let running = false;
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((f) => f());
/** How many thumbnails are still being made (for the "preparing" note). */
export const thumbBacklog = () => queue.length + (running ? 1 : 0);
export const onThumbs = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };
async function pump() {
  if (running) return;
  running = true;
  tell();
  while (queue.length) {
    await queue.shift()!();
    tell();
    await new Promise((r) => setTimeout(r, 40));
  }
  running = false;
  tell();
}

const wait = <T,>(p: Promise<T>, ms: number) => Promise.race([p, new Promise<never>((_, no) => setTimeout(() => no(new Error("too slow")), ms))]);

async function draw(path: string, kind: "image" | "video"): Promise<string> {
  const url = mediaUrl(path);
  let source: CanvasImageSource, w: number, h: number, done = () => {};
  if (kind === "image") {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.decoding = "async";
    img.src = url;
    await wait(img.decode(), 20_000);
    source = img; w = img.naturalWidth; h = img.naturalHeight;
    done = () => { img.src = ""; };
  } else {
    const v = document.createElement("video");
    v.crossOrigin = "anonymous";
    v.muted = true;
    v.preload = "metadata";
    v.src = url;
    await wait(new Promise<void>((ok, no) => { v.onloadedmetadata = () => ok(); v.onerror = () => no(new Error("video")); }), 10_000);
    const seeked = new Promise<void>((ok, no) => { v.onseeked = () => ok(); v.onerror = () => no(new Error("video")); });
    v.currentTime = Math.min(0.5, (v.duration || 1) / 2);
    await wait(seeked, 10_000);
    source = v; w = v.videoWidth; h = v.videoHeight;
    done = () => { v.removeAttribute("src"); v.load(); };
  }
  try {
    if (!w || !h) throw new Error("empty");
    const k = Math.min(1, MAX_EDGE / Math.max(w, h));
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(w * k));
    c.height = Math.max(1, Math.round(h * k));
    c.getContext("2d")!.drawImage(source, 0, 0, c.width, c.height);
    return c.toDataURL("image/jpeg", 0.78).split(",")[1];
  } finally {
    done();
  }
}

/** Makes the thumbnail (once) and says where it is; null = it couldn't be made, so the original is used. */
export function requestThumb(path: string, kind: "image" | "video"): Promise<string | null> {
  const have = idx()[path];
  if (have) return Promise.resolve(have);
  if (failed.has(path)) return Promise.resolve(null);
  let p = pending.get(path);
  if (!p) {
    p = new Promise<string | null>((resolve) => {
      queue.push(async () => {
        try {
          const data = await draw(path, kind);
          const { invoke } = await import("@tauri-apps/api/core");
          const file = await invoke<string>("media_save_thumb", { key: `${hash(path)}-${path.length}`, data });
          idx()[path] = file;
          save();
          resolve(file);
        } catch {
          failed.add(path);
          resolve(null);
        } finally {
          pending.delete(path);
        }
      });
      pump();
    });
    pending.set(path, p);
  }
  return p;
}
