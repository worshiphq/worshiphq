import { MediaThumb } from "./MediaThumb";
import { useEffect, useMemo, useRef, useState } from "react";
import { Camera, Film, FolderOpen, Image as ImageIcon, Download } from "lucide-react";
import { ImportDialog } from "./ImportDialog";
import type { Slide } from "../types";
import { GRADIENTS } from "../lib/themes";
import { isBackground, useMediaStore } from "../stores/media-store";
import { useShowStore } from "../stores/show-store";
import { useThemeStore } from "../stores/theme-store";
import { useNotesStore } from "../stores/notes-store";
import { themeKindFor } from "../lib/themes";
import { isDesktopApp, mediaUrl } from "../lib/media-src";

type Bg = NonNullable<Slide["background"]>;

/** A slide with only a background (no words). */
export function backgroundSlide(bg: Bg, label = "Background"): Slide {
  return { type: "song", label, content: { primaryText: "" }, template: { background: "#000", textLayout: "center" }, background: bg };
}

/**
 * The Background button, like EasyWorship's: pick a colour, picture or video. It goes to Preview first
 * (on top of whatever is in Preview); Enter or double-click sends it live.
 */
export function BackgroundPicker() {
  const [open, setOpen] = useState(false);
  const [bundled, setBundled] = useState<{ id: string; title: string; path: string; thumb: string }[]>([]);
  const items = useMediaStore((s) => s.items);
  const bgCameras = useMediaStore((s) => s.bgCameras);
  const [importOpen, setImportOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", esc);
    return () => { window.removeEventListener("mousedown", close); window.removeEventListener("keydown", esc); };
  }, [open]);

  useEffect(() => {
    if (!open || bundled.length || !isDesktopApp()) return;
    import("@tauri-apps/api/core").then(({ invoke }) => invoke<typeof bundled>("stock_bundled").then(setBundled).catch(() => {}));
  }, [open, bundled.length]);

  const [cams, setCams] = useState<MediaDeviceInfo[]>([]);
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    (async () => {
      const md = navigator.mediaDevices;
      if (!md?.enumerateDevices) return;
      let list = (await md.enumerateDevices().catch(() => [] as MediaDeviceInfo[])).filter((x) => x.kind === "videoinput");
      // Cameras have no names until the app has been allowed to use the camera once: ask, then look again.
      if (list.length && !list.some((c) => c.label)) {
        try { const s = await md.getUserMedia({ video: true }); s.getTracks().forEach((t) => t.stop()); } catch { /* not allowed or busy */ }
        list = (await md.enumerateDevices().catch(() => [] as MediaDeviceInfo[])).filter((x) => x.kind === "videoinput");
      }
      if (!cancelled) setCams(list.filter((c) => c.deviceId));
    })();
    return () => { cancelled = true; };
  }, [open]);
  // Only what was added as a background (Media › right-click › Add to backgrounds, or imported as backgrounds).
  const mine = useMemo(() => items.filter((i) => (i.kind === "image" || i.kind === "video") && isBackground(i)), [items]);
  // Every camera plugged in, the ones added on the Cameras page first.
  const myCams = useMemo(() => [...cams].sort((a, b) => Number(bgCameras.some((x) => x.id === b.deviceId)) - Number(bgCameras.some((x) => x.id === a.deviceId))), [cams, bgCameras]);

  /** Put the background on what is in Preview (or on its own), ready to go live. */
  function pick(bg: Bg, name: string, sendNow = false) {
    const { preview, setPreview, sendPreviewLive } = useShowStore.getState();
    const first = preview?.slides.find((s) => !s.media && s.content.primaryText?.trim());
    if (preview && first) {
      // Like EasyWorship: the pick is the background for everything of this kind (songs, Bible verses, announcements,
      // notes) until it is changed again. It replaces the backgrounds slides had of their own.
      if (first.notes) {
        useNotesStore.getState().setLook({ background: bg });
        setPreview(preview.title, preview.slides.map((s) => (s.notes ? { ...s, background: bg } : s)), preview.index, preview.songId);
      } else {
        const kind = themeKindFor(first.type);
        const themes = useThemeStore.getState();
        themes.updateBackground(kind, { kind: bg.kind, value: bg.value });
        themes.setOverride([kind], true);
        setPreview(preview.title, preview.slides.map((s) => { if (s.media || s.notes || themeKindFor(s.type) !== kind) return s; const { background: _b, ...rest } = s; return rest; }), preview.index, preview.songId);
      }
    }
    else setPreview(`Background: ${name}`, [backgroundSlide(bg, name)]);
    if (sendNow) { sendPreviewLive(); setOpen(false); }
  }

  const tile = "group relative aspect-video overflow-hidden rounded-md ring-1 ring-line hover:ring-2 hover:ring-primary";

  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen((o) => !o)}
        title="Pick a background. It goes to Preview first; press Enter or double-click to send it live."
        className={`flex h-9 items-center gap-1.5 rounded-lg border px-3 text-[13px] font-semibold transition-colors ${open ? "border-primary bg-primary-soft text-primary-bright" : "border-line-bright text-ink hover:bg-surface-4"}`}
      >
        <ImageIcon className="size-4" /> Background
      </button>
      {importOpen && <ImportDialog focus="backgrounds" onClose={() => setImportOpen(false)} />}
      {open && (
        <div className="absolute left-0 top-full z-[70] mt-1 w-[min(560px,90vw)] rounded-xl border border-line-bright bg-surface-2 p-3 shadow-[0_16px_40px_rgba(15,23,42,0.25)]">
          <p className="mb-2 text-[12px] text-ink-muted">Click to put it in <b>Preview</b>. Double-click to show it now.</p>
          <div className="mb-2 flex flex-wrap items-center gap-1.5">
            <button onClick={() => useMediaStore.getState().pickFiles(true)} className="flex h-8 items-center gap-1.5 rounded-lg bg-surface-4 px-2.5 text-[12px] font-semibold text-ink hover:bg-surface-5"><FolderOpen className="size-3.5" /> Add from this computer…</button>
            {isDesktopApp() && <button onClick={() => setImportOpen(true)} className="flex h-8 items-center gap-1.5 rounded-lg bg-surface-4 px-2.5 text-[12px] font-semibold text-ink hover:bg-surface-5"><Download className="size-3.5" /> From EasyWorship…</button>}
          </div>
          <div className="max-h-[60vh] space-y-3 overflow-y-auto pr-1">
            <Group title="Colours">
              {GRADIENTS.map((g) => (
                <button key={g.value} title={g.label} className={tile} style={{ background: g.value }}
                  onClick={() => pick({ kind: g.value.startsWith("#") ? "color" : "gradient", value: g.value }, g.label)}
                  onDoubleClick={() => pick({ kind: g.value.startsWith("#") ? "color" : "gradient", value: g.value }, g.label, true)} />
              ))}
            </Group>
            {myCams.length > 0 && (
              <Group title="Live camera behind the words">
                {myCams.map((c) => (
                  <button key={c.deviceId} title={c.label} className={tile + " grid place-items-center bg-ink text-[11px] font-semibold text-white"}
                    onClick={() => pick({ kind: "camera", value: c.deviceId }, c.label || "Camera")}
                    onDoubleClick={() => pick({ kind: "camera", value: c.deviceId }, c.label || "Camera", true)}>
                    <span className="flex flex-col items-center gap-1 px-1 text-center"><Camera className="size-4" />{(c.label || "Camera").slice(0, 22)}</span>
                  </button>
                ))}
              </Group>
            )}
            {mine.length > 0 && (
              <Group title="My backgrounds">
                {mine.map((m) => (
                  <button key={m.id} title={m.name} className={tile}
                    onClick={() => pick({ kind: m.kind === "video" ? "video" : "image", value: m.path }, m.name)}
                    onDoubleClick={() => pick({ kind: m.kind === "video" ? "video" : "image", value: m.path }, m.name, true)}>
                    {m.kind === "video"
                      ? <><MediaThumb path={m.path} kind="video" /><Film className="absolute left-1 top-1 size-3.5 text-white drop-shadow" /></>
                      : <MediaThumb path={m.path} kind="image" />}
                  </button>
                ))}
              </Group>
            )}
            {mine.length === 0 && myCams.length === 0 && (
              <p className="rounded-lg bg-surface-4/60 px-3 py-2 text-[12px] text-ink-muted">Nothing of yours here yet. In <b>Media</b>, right-click a picture or video and choose <b>Add to backgrounds</b>, or add some with the buttons above.</p>
            )}
            {bundled.length > 0 && (
              <Group title="WorshipHQ backgrounds">
                {bundled.map((b) => (
                  <button key={b.id} title={b.title} className={tile}
                    onClick={() => pick({ kind: "image", value: b.path }, b.title)}
                    onDoubleClick={() => pick({ kind: "image", value: b.path }, b.title, true)}>
                    <img src={mediaUrl(b.thumb)} alt="" className="h-full w-full object-cover" loading="lazy" />
                  </button>
                ))}
              </Group>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="mb-1.5 text-[12px] font-bold uppercase tracking-wide text-ink-muted">{title}</div>
      <div className="grid grid-cols-4 gap-2 sm:grid-cols-5">{children}</div>
    </div>
  );
}

/** The same choices as the Background button, for places that keep the pick themselves (e.g. Notes › Look). */
export function BackgroundChoices({ value, onPick }: { value?: Bg; onPick: (bg: Bg | undefined) => void }) {
  const items = useMediaStore((s) => s.items);
  const [bundled, setBundled] = useState<{ id: string; title: string; path: string; thumb: string }[]>([]);
  useEffect(() => {
    if (!isDesktopApp()) return;
    import("@tauri-apps/api/core").then(({ invoke }) => invoke<typeof bundled>("stock_bundled").then(setBundled).catch(() => {}));
  }, []);
  const mine = useMemo(() => items.filter((i) => (i.kind === "image" || i.kind === "video") && isBackground(i)), [items]);
  const tile = (on: boolean) => `relative aspect-video overflow-hidden rounded-md ring-1 hover:ring-2 hover:ring-primary ${on ? "ring-2 ring-primary" : "ring-line"}`;
  return (
    <div className="grid gap-2">
      <button onClick={() => onPick(undefined)} className={`h-8 rounded-lg px-2.5 text-left text-[13px] font-semibold ${!value ? "bg-primary-soft text-primary-bright" : "bg-surface-4 text-ink-muted hover:text-ink"}`}>No background (as the screen)</button>
      <div className="grid grid-cols-3 gap-1.5">
        {GRADIENTS.map((g) => <button key={g.value} title={g.label} className={tile(value?.value === g.value)} style={{ background: g.value }} onClick={() => onPick({ kind: g.value.startsWith("#") ? "color" : "gradient", value: g.value })} />)}
        {mine.map((m) => (
          <button key={m.id} title={m.name} className={tile(value?.value === m.path)} onClick={() => onPick({ kind: m.kind === "video" ? "video" : "image", value: m.path })}>
            <MediaThumb path={m.path} kind={m.kind === "video" ? "video" : "image"} />
          </button>
        ))}
        {bundled.map((b) => (
          <button key={b.id} title={b.title} className={tile(value?.value === b.path)} onClick={() => onPick({ kind: "image", value: b.path })}>
            <img src={mediaUrl(b.thumb)} alt="" className="h-full w-full object-cover" loading="lazy" />
          </button>
        ))}
      </div>
    </div>
  );
}
