import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useShowStore } from "../stores/show-store";
import {
  Check, Film, Image as ImageIcon, ImagePlus, Loader2, MonitorOff, MonitorPlay, Pause, Play, Plus,
  RotateCcw, Search, Trash2, Upload, X, Church, Camera, LayoutGrid, Shapes, Sparkles, SlidersHorizontal, Download, Layers,
} from "lucide-react";
import { isBackground, useMediaStore, type MediaItem } from "../stores/media-store";
import { useProjectionStore } from "../stores/projection-store";
import { buildMediaSlide, controlVideo, defaultMediaOptions, mediaToServiceItem, type MediaOptions } from "../lib/media-slides";
import { formatBytes, isDesktopApp, mediaUrl } from "../lib/media-src";
import { SlidePreview } from "./SlidePreview";
import { useContextMenu } from "./ContextMenu";
import { useThemeStore } from "../stores/theme-store";
import { useAudioStore, formatTime } from "../stores/audio-store";
import { presentationSlides, presentationToServiceItem } from "../lib/media-slides";
import { Music2, Presentation as PresIcon, Square as StopIcon, Repeat, Volume2 } from "lucide-react";
import type { ThemeKind } from "../lib/themes";
import { StockLibrary } from "./StockLibrary";
import { CameraSources } from "./CameraSources";
import { DeckLibrary } from "./DeckLibrary";
import { ImportDialog } from "./ImportDialog";
import { MediaThumb } from "./MediaThumb";
import { onThumbs, thumbBacklog } from "../lib/thumbs";

type Filter = "all" | "image" | "video" | "audio" | "presentations" | "stock" | "camera" | "slides";

/** How the library is laid out (kept between visits). */
type Sort = "name" | "name-desc" | "newest" | "oldest" | "most-used" | "recent" | "largest" | "smallest";
type Narrow = "all" | "backgrounds" | "used" | "never" | "week" | "easyworship" | "stock" | "mine";
const SORTS: [Sort, string][] = [["name", "Name A–Z"], ["name-desc", "Name Z–A"], ["newest", "Newest added"], ["oldest", "Oldest added"], ["most-used", "Most used"], ["recent", "Used most recently"], ["largest", "Largest file"], ["smallest", "Smallest file"]];
const NARROWS: [Narrow, string][] = [["all", "Everything"], ["backgrounds", "My backgrounds"], ["used", "Used before"], ["never", "Never used"], ["week", "Added this week"], ["easyworship", "From EasyWorship"], ["stock", "WorshipHQ free backgrounds"], ["mine", "Added by me"]];
const VIEW_KEY = "whq-media-view";
const THUMB_MIN = 110, THUMB_MAX = 420;
function savedView(): { sort: Sort; narrow: Narrow; thumb: number } {
  try {
    const v = JSON.parse(localStorage.getItem(VIEW_KEY) ?? "{}");
    return {
      sort: SORTS.some(([k]) => k === v.sort) ? v.sort : "name",
      narrow: NARROWS.some(([k]) => k === v.narrow) ? v.narrow : "all",
      thumb: typeof v.thumb === "number" ? Math.min(THUMB_MAX, Math.max(THUMB_MIN, v.thumb)) : 190,
    };
  } catch { return { sort: "name", narrow: "all", thumb: 190 }; }
}
const WEEK = 7 * 24 * 3600 * 1000;
function sortItems(list: MediaItem[], sort: Sort): MediaItem[] {
  const byName = (a: MediaItem, b: MediaItem) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
  const out = [...list];
  out.sort((a, b) => {
    switch (sort) {
      case "name-desc": return byName(b, a);
      case "newest": return b.addedAt - a.addedAt || byName(a, b);
      case "oldest": return a.addedAt - b.addedAt || byName(a, b);
      case "most-used": return (b.uses ?? 0) - (a.uses ?? 0) || byName(a, b);
      case "recent": return (b.lastUsed ?? 0) - (a.lastUsed ?? 0) || byName(a, b);
      case "largest": return b.size - a.size || byName(a, b);
      case "smallest": return a.size - b.size || byName(a, b);
      default: return byName(a, b);
    }
  });
  return out;
}
const when = (t?: number) => (t ? new Date(t).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "never");
/** The small line under a name that goes with how the list is sorted. */
function detail(i: MediaItem, sort: Sort): string {
  if (sort === "most-used") return i.uses ? `Used ${i.uses} time${i.uses === 1 ? "" : "s"}` : "Never used";
  if (sort === "recent") return `Last used ${when(i.lastUsed)}`;
  if (sort === "newest" || sort === "oldest") return `Added ${when(i.addedAt)}`;
  if (sort === "largest" || sort === "smallest") return formatBytes(i.size);
  return "";
}

export function MediaView() {
  const { items, importing, error, pickFiles, importPaths, importBrowserFiles, remove, rename, clearError, presentations, importPresentation, removePresentation, renamePresentation } = useMediaStore();
  const [presId, setPresId] = useState<string | null>(null);
  const pres = presentations.find((p) => p.id === presId) ?? null;
  const { currentSlide, isLive, isBlack, projectionOpen, goLive, goClear, openProjection, addToService, logo, setLogo } = useProjectionStore();

  const [filter, setFilter] = useState<Filter>("image");
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [options, setOptions] = useState<Record<string, MediaOptions>>({});
  const [dragOver, setDragOver] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const menu = useContextMenu();
  const setBackground = (item: MediaItem, kinds: ThemeKind[]) => {
    const { updateBackground } = useThemeStore.getState();
    for (const k of kinds) updateBackground(k, { kind: item.kind === "video" ? "video" : "image", value: item.path });
    setToast(`“${item.name}” is now the background for ${kinds.length === 3 ? "everything" : kinds.map((k) => ({ song: "songs", scripture: "Bible verses", announcement: "announcements" })[k]).join(" and ")}`);
  };

  const [view, setView] = useState(savedView);
  const [importOpen, setImportOpen] = useState(false);
  const grid = useRef<HTMLDivElement>(null);
  const [backlog, setBacklog] = useState(thumbBacklog());
  useEffect(() => onThumbs(() => setBacklog(thumbBacklog())), []);
  const [viewOpen, setViewOpen] = useState(false);
  const [viewAt, setViewAt] = useState({ top: 0, right: 0 });
  const viewBox = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!viewOpen) return;
    const close = (e: MouseEvent) => { if (!viewBox.current?.contains(e.target as Node)) setViewOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); setViewOpen(false); } };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", esc, true);
    return () => { window.removeEventListener("mousedown", close); window.removeEventListener("keydown", esc, true); };
  }, [viewOpen]);
  const setLook = (v: Partial<typeof view>) => setView((o) => {
    const n = { ...o, ...v };
    try { localStorage.setItem(VIEW_KEY, JSON.stringify(n)); } catch { /* ignore */ }
    return n;
  });
  const shown = useMemo(() => {
    const now = Date.now();
    const keep = (i: MediaItem) => {
      switch (view.narrow) {
        case "backgrounds": return isBackground(i);
        case "used": return (i.uses ?? 0) > 0;
        case "never": return !i.uses;
        case "week": return now - i.addedAt < WEEK;
        case "easyworship": return i.from === "easyworship";
        case "stock": return !!i.stockId;
        case "mine": return !i.stockId && i.from !== "easyworship";
        default: return true;
      }
    };
    const q = query.trim().toLowerCase();
    return sortItems(items.filter((i) => (filter === "all" || i.kind === filter) && keep(i) && (!q || i.name.toLowerCase().includes(q))), view.sort);
  }, [items, filter, query, view.sort, view.narrow]);
  const inLibrary = filter === "all" || filter === "image" || filter === "video" || filter === "audio";
  // Ctrl + scroll changes the size of the pictures, like in Windows.
  const zoomRef = useRef(view.thumb);
  zoomRef.current = view.thumb;
  useEffect(() => {
    const el = grid.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      setLook({ thumb: Math.min(THUMB_MAX, Math.max(THUMB_MIN, zoomRef.current + (e.deltaY < 0 ? 20 : -20))) });
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  });
  const selected = items.find((i) => i.id === selectedId) ?? null;
  const opts = selected ? options[selected.id] ?? defaultMediaOptions(selected) : null;
  const slide = selected && opts && selected.kind !== "audio" ? buildMediaSlide(selected, opts) : null;
  const liveMedia = isLive && !isBlack && currentSlide?.media ? currentSlide.media : null;
  const selectedIsLive = !!selected && liveMedia?.src === selected.path;

  useEffect(() => { setConfirmDelete(false); }, [selectedId]);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 2500);
    return () => clearTimeout(t);
  }, [toast]);

  // Desktop app: files dragged from Explorer onto the window.
  useEffect(() => {
    if (!isDesktopApp()) return;
    let unlisten: (() => void) | undefined;
    (async () => {
      const { getCurrentWebview } = await import("@tauri-apps/api/webview");
      unlisten = await getCurrentWebview().onDragDropEvent((e) => {
        const p = e.payload;
        if (p.type === "enter" || p.type === "over") setDragOver(true);
        else if (p.type === "leave") setDragOver(false);
        else if (p.type === "drop") {
          setDragOver(false);
          importPaths(p.paths).then((added) => { if (added[0]) setSelectedId(added[0].id); });
        }
      });
    })();
    return () => unlisten?.();
  }, [importPaths]);

  async function addFiles() {
    if (isDesktopApp()) {
      const added = await pickFiles();
      if (added[0]) setSelectedId(added[0].id);
    } else {
      fileInput.current?.click();
    }
  }

  function setOpt(changes: Partial<MediaOptions>) {
    if (!selected || !opts) return;
    setOptions((o) => ({ ...o, [selected.id]: { ...opts, ...changes } }));
  }

  function show() {
    if (!slide || !selected) return;
    useShowStore.getState().setPreview(selected.name, [slide]);
    useShowStore.getState().sendPreviewLive(0);
  }

  // Menu bar: File › Add pictures…, Import PowerPoint or PDF…, Media › Free backgrounds.
  useEffect(() => {
    const on = (e: Event) => {
      const a = (e as CustomEvent).detail;
      if (a === "media:add") addFiles();
      else if (a === "media:presentation") importPresentation().then((pr) => { if (pr) { setFilter("presentations"); setPresId(pr.id); } });
      else if (a === "media:free") setFilter("stock");
      else if (a === "media:design") { setFilter("slides"); setTimeout(() => window.dispatchEvent(new CustomEvent("whq-menu", { detail: "deck:new" })), 50); }
    };
    window.addEventListener("whq-menu", on);
    return () => window.removeEventListener("whq-menu", on);
  });

  return (
    <div
      className="relative grid h-full min-h-0 grid-cols-1 gap-3 overflow-y-auto p-3 lg:grid-cols-[minmax(0,1fr)_320px] xl:grid-cols-[minmax(0,1fr)_360px] lg:overflow-hidden"

      onDragOver={(e) => { if (!isDesktopApp() && e.dataTransfer.types.includes("Files")) { e.preventDefault(); setDragOver(true); } }}
      onDragLeave={(e) => { if (e.currentTarget === e.target) setDragOver(false); }}
      onDrop={(e) => {
        if (isDesktopApp()) return;
        e.preventDefault();
        setDragOver(false);
        const added = importBrowserFiles([...e.dataTransfer.files]);
        if (added[0]) setSelectedId(added[0].id);
      }}
    >
      {importOpen && <ImportDialog focus={filter === "video" ? "videos" : filter === "audio" ? "sounds" : filter === "image" ? "pictures" : "all"} onClose={() => setImportOpen(false)} />}
      <input
        ref={fileInput}
        type="file"
        multiple
        accept="image/*,video/*"
        className="hidden"
        onChange={(e) => {
          const added = importBrowserFiles([...(e.target.files ?? [])]);
          if (added[0]) setSelectedId(added[0].id);
          e.target.value = "";
        }}
      />

      {/* ─── Library ─── */}
      <section className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-line bg-surface-2 shadow-sm max-lg:min-h-[480px]">
        <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-2 border-b border-line px-3 py-2.5">
          <h2 className="mr-1 text-[18px] font-bold text-ink">Media</h2>
          <div role="tablist" aria-label="What to show" className="flex items-center rounded-lg bg-surface-4 p-0.5">
            {([["image", "Images", ImageIcon], ["video", "Videos", Film], ["audio", "Audio", Music2], ["presentations", "Presentations", PresIcon], ["slides", "My slides", Shapes], ["stock", "Free backgrounds", Sparkles], ["camera", "Camera", Camera], ["all", "All", LayoutGrid]] as [Filter, string, typeof Film][]).map(([f, label, Icon]) => (
              <button
                key={f}
                role="tab"
                onClick={() => setFilter(f)}
                aria-selected={filter === f}
                aria-label={label}
                title={label}
                className={`flex h-8 items-center gap-1.5 rounded-md px-2 text-[13px] font-semibold ${filter === f ? "bg-surface-2 text-primary-bright shadow-sm" : "text-ink-muted hover:text-ink"}`}
              >
                <Icon className="size-4 shrink-0" />
                {filter === f && <span className="whitespace-nowrap">{label}</span>}
              </button>
            ))}
          </div>
          <div className="relative min-w-[120px] flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-faint" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search by name"
              className="h-9 w-full rounded-lg border border-line-bright pl-9 pr-3 text-[14px] text-ink outline-none focus:border-primary"
            />
          </div>
          {inLibrary && items.length > 0 && (
            <div ref={viewBox} className="relative">
              <button onClick={() => { const b = viewBox.current?.getBoundingClientRect(); if (b) setViewAt({ top: Math.max(8, Math.min(b.bottom + 4, window.innerHeight - 280)), right: window.innerWidth - b.right }); setViewOpen(!viewOpen); }} aria-expanded={viewOpen} title="Sort, filter and picture size"
                className={`relative grid size-10 place-items-center rounded-lg border border-line-bright text-ink hover:bg-surface-4 ${viewOpen ? "bg-surface-4" : ""}`}>
                <SlidersHorizontal className="size-4" aria-label="View" />
                {(view.narrow !== "all" || view.sort !== "name") && <span className="absolute right-1.5 top-1.5 size-2 rounded-full bg-primary" />}
              </button>
              {viewOpen && (
                <div style={{ top: viewAt.top, right: viewAt.right, maxHeight: `calc(100vh - ${viewAt.top + 12}px)` }} className="fixed z-50 grid w-64 gap-3 overflow-y-auto rounded-xl border border-line-bright bg-surface-2 p-3 shadow-xl">
                  <label className="grid gap-1 text-[12px] font-semibold text-ink-muted">Picture size
                    <input type="range" min={THUMB_MIN} max={THUMB_MAX} step={10} value={view.thumb} onChange={(e) => setLook({ thumb: +e.target.value })} aria-label="Size of the pictures" className="accent-[var(--color-primary)]" />
                    <span className="text-[11px] font-normal text-ink-faint">Ctrl and scroll does the same</span>
                  </label>
                  <label className="grid gap-1 text-[12px] font-semibold text-ink-muted">Sort by
                    <select value={view.sort} onChange={(e) => setLook({ sort: e.target.value as Sort })} aria-label="Sort by" className="h-9 rounded-lg border border-line bg-surface px-2 text-[14px] font-normal text-ink">
                      {SORTS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                    </select>
                  </label>
                  <label className="grid gap-1 text-[12px] font-semibold text-ink-muted">Show
                    <select value={view.narrow} onChange={(e) => setLook({ narrow: e.target.value as Narrow })} aria-label="Show" className="h-9 rounded-lg border border-line bg-surface px-2 text-[14px] font-normal text-ink">
                      {NARROWS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                    </select>
                  </label>
                  <p className="text-[12px] text-ink-muted">{shown.length} of {items.filter((i) => filter === "all" || i.kind === filter).length}</p>
                </div>
              )}
            </div>
          )}
          {inLibrary && isDesktopApp() && <button onClick={() => setImportOpen(true)} title={filter === "video" ? "Bring over videos from EasyWorship" : filter === "audio" ? "Bring over sounds from EasyWorship" : filter === "image" ? "Bring over pictures from EasyWorship" : "Bring over pictures, videos and sounds from EasyWorship"} aria-label="From EasyWorship" className="grid size-10 place-items-center rounded-lg border border-line-bright text-ink hover:bg-surface-4"><Download className="size-4" /></button>}
          {filter !== "presentations" && <button
            onClick={addFiles}
            disabled={importing}
            className="flex h-10 items-center gap-2 rounded-lg bg-primary px-4 text-[14px] font-bold text-white hover:bg-primary-bright disabled:opacity-70"
          >
            {importing ? <Loader2 className="size-4 whq-spin" /> : <ImagePlus className="size-4" />}
            <span className="max-xl:hidden">{importing ? "Copying…" : "Add pictures, videos or audio"}</span><span className="xl:hidden">{importing ? "Copying…" : "Add"}</span>
          </button>}
          {filter === "presentations" && <button
            onClick={async () => { const p = await importPresentation(); if (p) { setFilter("presentations"); setPresId(p.id); } }}
            disabled={importing}
            className="flex h-10 items-center gap-2 rounded-lg bg-primary px-4 text-[14px] font-bold text-white hover:bg-primary-bright disabled:opacity-60"
          >
            <PresIcon className="size-4" /> Import PowerPoint or PDF
          </button>}
        </div>

        {error && (
          <div className="mx-4 mt-3 flex items-center gap-2 rounded-lg bg-danger/10 px-3 py-2 text-[13px] text-danger">
            <span className="flex-1">{error}</span>
            <button onClick={clearError} aria-label="Dismiss"><X className="size-4" /></button>
          </div>
        )}

        {filter === "slides" ? (
          <DeckLibrary />
        ) : filter === "camera" ? (
          <CameraSources />
        ) : filter === "stock" ? (
          <StockLibrary onAdded={(item) => { setSelectedId(item.id); setToast(`“${item.name}” added to your Media`); }} />
        ) : filter === "presentations" ? (
          <div className="flex-1 overflow-y-auto p-4">
            {presentations.length === 0 ? (
              <button onClick={() => importPresentation().then((p) => p && setPresId(p.id))} className="flex w-full flex-col items-center justify-center gap-3 rounded-xl border-2 border-dashed border-line-bright p-10 text-center hover:border-primary hover:bg-primary-soft/30">
                <PresIcon className="size-10 text-ink-faint" />
                <span className="text-[17px] font-semibold text-ink">Import a PowerPoint or PDF</span>
                <span className="max-w-md text-[14px] text-ink-muted">Each slide or page becomes a picture you can show, step through with the arrow keys, and add to the service. PowerPoint files need Microsoft PowerPoint on this computer; PDFs work on any Windows 10 or 11 computer.</span>
              </button>
            ) : (
              <div className="grid gap-3" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(210px, 1fr))" }}>
                {presentations.map((p) => (
                  <button key={p.id} onClick={() => setPresId(p.id)} className={`rounded-lg p-1.5 text-left ${p.id === presId ? "bg-primary-soft ring-2 ring-primary" : "hover:bg-surface-4"}`}>
                    <div className="relative aspect-video overflow-hidden rounded-md bg-ink ring-1 ring-line">
                      <img src={mediaUrl(p.slides[0])} alt="" className="h-full w-full object-contain" />
                    </div>
                    <div className="mt-1.5 flex items-center gap-1.5 px-0.5">
                      <PresIcon className="size-3.5 shrink-0 text-ink-faint" />
                      <span className="min-w-0 flex-1 truncate text-[13px] font-semibold text-ink">{p.name}</span>
                      <span className="text-[12px] text-ink-muted">{p.slides.length}</span>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : items.length === 0 ? (
          <button onClick={addFiles} className="m-4 flex flex-1 flex-col items-center justify-center gap-3 rounded-xl border-2 border-dashed border-line-bright text-center hover:border-primary hover:bg-primary-soft/30">
            <Upload className="size-10 text-ink-faint" />
            <span className="text-[17px] font-semibold text-ink">Add your first pictures or videos</span>
            <span className="max-w-md text-[14px] text-ink-muted">
              Click here, or drag files from your computer or USB stick onto this window. They are copied into WorshipHQ, so they keep working after you unplug the USB stick.
            </span>
            <span className="text-[13px] text-ink-faint">Pictures: JPG, PNG, GIF, WEBP · Videos: MP4, WEBM, MOV</span>
            {isDesktopApp() && <span role="button" tabIndex={0} onClick={(e) => { e.stopPropagation(); setImportOpen(true); }} onKeyDown={(e) => { if (e.key === "Enter") { e.stopPropagation(); setImportOpen(true); } }} className="mt-2 rounded-lg border border-line-bright px-4 py-2 text-[14px] font-semibold text-ink hover:bg-surface-4">Bring over what is in EasyWorship</span>}
            <span
              role="button"
              tabIndex={0}
              onClick={(e) => { e.stopPropagation(); setFilter("stock"); }}
              onKeyDown={(e) => { if (e.key === "Enter") { e.stopPropagation(); setFilter("stock"); } }}
              className="mt-2 rounded-lg bg-primary px-4 py-2 text-[14px] font-bold text-white hover:bg-primary-bright"
            >
              Or browse WorshipHQ's free backgrounds
            </span>
          </button>
        ) : (
          <div ref={grid} className="flex-1 overflow-y-auto p-4">
            {backlog > 1 && <p role="status" className="mb-2 text-[12px] text-ink-faint">Preparing small pictures so this page loads fast from now on ({backlog} left). This is done once.</p>}
            <div className="grid gap-3" style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${view.thumb}px, 1fr))` }}>
              {shown.map((item) => {
                const on = item.id === selectedId;
                const live = liveMedia?.src === item.path;
                return (
                  <button
                    key={item.id}
                    onClick={() => { setSelectedId(item.id); if (item.kind !== "audio") useShowStore.getState().setPreview(item.name, [buildMediaSlide(item, options[item.id] ?? defaultMediaOptions(item))]); }}
                    onDoubleClick={() => { setSelectedId(item.id); if (item.kind === "audio") return; useShowStore.getState().setPreview(item.name, [buildMediaSlide(item, options[item.id] ?? defaultMediaOptions(item))]); useShowStore.getState().sendPreviewLive(0); }}
                    onContextMenu={menu.open(() => {
                      setSelectedId(item.id);
                      const o = options[item.id] ?? defaultMediaOptions(item);
                      const bgWord = item.kind === "video" ? "video background" : "background";
                      return [
                        { label: "Show on screen", icon: <MonitorPlay className="size-4" />, onClick: () => { if (isDesktopApp() && !projectionOpen) openProjection(); goLive(buildMediaSlide(item, o)); } },
                        { label: "Add to service", icon: <Plus className="size-4" />, onClick: () => { addToService(mediaToServiceItem(item, o)); setToast(`${item.name} added to the service`); } },
                        ...(item.kind !== "audio" ? [{ label: isBackground(item) ? "Remove from backgrounds" : "Add to backgrounds", icon: <Layers className="size-4" />, onClick: () => { useMediaStore.getState().setBackground([item.id], !isBackground(item)); setToast(isBackground(item) ? `${item.name} is no longer a background` : `${item.name} is in the Background list`); } }] : []),
                        { divider: true },
                        { heading: `Use as ${bgWord}` },
                        { label: "For songs", icon: <ImageIcon className="size-4" />, onClick: () => setBackground(item, ["song"]) },
                        { label: "For Bible verses", icon: <ImageIcon className="size-4" />, onClick: () => setBackground(item, ["scripture"]) },
                        { label: "For announcements", icon: <ImageIcon className="size-4" />, onClick: () => setBackground(item, ["announcement"]) },
                        { label: "For everything", icon: <ImageIcon className="size-4" />, onClick: () => setBackground(item, ["song", "scripture", "announcement"]) },
                        { divider: true },
                        ...(item.kind === "image" ? [{ label: logo?.src === item.path ? "Stop using as church logo" : "Use as church logo", icon: <Church className="size-4" />, onClick: () => setLogo(logo?.src === item.path ? null : { src: item.path, kind: "image" as const }) }] : []),
                        { label: "Delete", icon: <Trash2 className="size-4" />, danger: true, onClick: () => { remove(item.id); setSelectedId(null); } },
                      ];
                    })}
                    className={`relative rounded-lg p-1.5 text-left transition-colors ${on ? "bg-primary-soft ring-2 ring-primary" : "hover:bg-surface-4"}`}
                  >
                    <Thumb item={item} live={live} />
                    {isBackground(item) && <span title="In the Background list" className="pointer-events-none absolute right-2.5 top-2.5 grid size-6 place-items-center rounded-md bg-primary text-white shadow"><Layers className="size-3.5" /></span>}
                    <div className="mt-1.5 flex items-center gap-1.5 px-0.5">
                      {item.kind === "video" ? <Film className="size-3.5 shrink-0 text-ink-faint" /> : <ImageIcon className="size-3.5 shrink-0 text-ink-faint" />}
                      <span className="min-w-0 flex-1 truncate text-[13px] font-semibold text-ink">{item.name}</span>
                      {live && <span className="rounded bg-danger px-1.5 py-0.5 text-[10px] font-bold text-white">ON SCREEN</span>}
                      {logo?.src === item.path && <Church className="size-3.5 text-primary-bright" aria-label="Church logo" />}
                    </div>
                    {detail(item, view.sort) && <p className="truncate px-0.5 text-[11px] text-ink-faint">{detail(item, view.sort)}</p>}
                  </button>
                );
              })}
            </div>
            {shown.length === 0 && <p className="py-12 text-center text-[14px] text-ink-muted">{query ? `Nothing matches “${query}”.` : "Nothing here with that filter."}</p>}
          </div>
        )}
      </section>

      {/* ─── Selected item ─── */}
      <div className="flex min-h-0 flex-col gap-3 overflow-y-auto">
        {filter === "presentations" ? (
          <section className="rounded-xl border border-line bg-surface-2 p-3 shadow-sm">
            {!pres ? (
              <div className="py-10 text-center text-[14px] text-ink-muted">Click a presentation to see its slides.</div>
            ) : (
              <>
                <input value={pres.name} onChange={(e) => renamePresentation(pres.id, e.target.value)} aria-label="Name"
                  className="mb-1 w-full rounded-md bg-transparent px-1 text-[16px] font-bold text-ink outline-none hover:bg-surface-4 focus:bg-surface-4" />
                <p className="mb-2 px-1 text-[12px] text-ink-muted">{pres.slides.length} slides · click one to show it</p>
                <div className="grid max-h-[46vh] grid-cols-2 gap-2 overflow-y-auto pr-1">
                  {presentationSlides(pres).map((sl, i) => (
                    <button key={i} onClick={() => { if (isDesktopApp() && !projectionOpen) openProjection(); goLive(sl); }} className="rounded-md p-0.5 text-left hover:bg-surface-4">
                      <SlidePreview slide={sl} highlight={liveMedia?.src === sl.media!.src ? "live" : undefined} />
                      <span className="text-[11px] font-semibold text-ink-muted">{i + 1}</span>
                    </button>
                  ))}
                </div>
                <div className="mt-3 flex flex-col gap-2">
                  <button onClick={() => { addToService(presentationToServiceItem(pres)); setToast(`${pres.name} added to the service`); }} className="flex h-11 items-center justify-center gap-2 rounded-xl bg-primary text-[15px] font-bold text-white hover:bg-primary-bright">
                    <Plus className="size-5" /> Add to service
                  </button>
                  {toast && <p role="status" className="fade-in flex items-center gap-2 rounded-lg bg-success/10 px-3 py-2 text-[13px] font-medium text-success"><Check className="size-4" /> {toast}</p>}
                  <button onClick={() => { removePresentation(pres.id); setPresId(null); }} className="flex h-9 items-center justify-center gap-2 rounded-lg text-[13px] font-semibold text-ink-faint hover:bg-danger/10 hover:text-danger">
                    <Trash2 className="size-4" /> Delete
                  </button>
                </div>
              </>
            )}
          </section>
        ) : selected?.kind === "audio" ? (
          <AudioPanel item={selected} onRename={(n) => rename(selected.id, n)} onDelete={() => { remove(selected.id); setSelectedId(null); }} />
        ) : (
        <section className="rounded-xl border border-line bg-surface-2 p-3 shadow-sm">
          {!selected || !opts || !slide ? (
            <div className="py-10 text-center text-[14px] text-ink-muted">Click a picture or video to see options.</div>
          ) : (
            <>
              <input
                value={selected.name}
                onChange={(e) => rename(selected.id, e.target.value)}
                aria-label="Name"
                className="mb-1 w-full rounded-md bg-transparent px-1 text-[16px] font-bold text-ink outline-none hover:bg-surface-4 focus:bg-surface-4"
              />
              <p className="mb-2 px-1 text-[12px] text-ink-muted">
                {selected.kind === "video" ? "Video" : "Picture"}{selected.size ? ` · ${formatBytes(selected.size)}` : ""}
                {selected.temporary && " · browser preview only, gone after reload"}
              </p>
              <SlidePreview slide={slide} playable highlight={selectedIsLive ? "live" : "ready"} />

              <div className="mt-3 space-y-3">
                <Choice
                  label="On the screen"
                  value={opts.fit}
                  options={[["contain", "Show it all"], ["cover", "Fill the screen"]]}
                  onChange={(v) => setOpt({ fit: v as MediaOptions["fit"] })}
                />
                {selected.kind === "video" && (
                  <div className="flex flex-wrap gap-x-5 gap-y-2 text-[14px] text-ink">
                    <label className="flex cursor-pointer items-center gap-2">
                      <input type="checkbox" checked={opts.sound} onChange={(e) => setOpt({ sound: e.target.checked })} className="size-4 accent-[var(--color-primary)]" />
                      Play the sound
                    </label>
                    <label className="flex cursor-pointer items-center gap-2">
                      <input type="checkbox" checked={opts.loop} onChange={(e) => setOpt({ loop: e.target.checked })} className="size-4 accent-[var(--color-primary)]" />
                      Repeat (loop)
                    </label>
                    <label className="flex cursor-pointer items-center gap-2">
                      <input type="checkbox" checked={!!opts.fade} onChange={(e) => setOpt({ fade: e.target.checked })} className="size-4 accent-[var(--color-primary)]" />
                      Fade in and out
                    </label>
                    <label className="flex cursor-pointer items-center gap-2">
                      <input type="checkbox" checked={!!opts.next} onChange={(e) => setOpt({ next: e.target.checked })} className="size-4 accent-[var(--color-primary)]" />
                      When it ends, go to the next slide
                    </label>
                    <label className="flex items-center gap-1.5">Start at
                      <input type="number" min={0} step={1} value={opts.start ?? 0} onChange={(e) => setOpt({ start: Math.max(0, Number(e.target.value) || 0) })} className="h-8 w-16 rounded-md border border-line-bright px-1.5" /> s
                    </label>
                    <label className="flex items-center gap-1.5">Stop at
                      <input type="number" min={0} step={1} value={opts.end ?? 0} onChange={(e) => setOpt({ end: Math.max(0, Number(e.target.value) || 0) })} className="h-8 w-16 rounded-md border border-line-bright px-1.5" /> s <span className="text-[12px] text-ink-faint">(0 = to the end)</span>
                    </label>
                  </div>
                )}
              </div>

              <div className="mt-4 flex flex-col gap-2">
                <button onClick={show} className="flex h-12 items-center justify-center gap-2 rounded-xl bg-primary text-[16px] font-bold text-white hover:bg-primary-bright">
                  <MonitorPlay className="size-5" /> Show on screen
                </button>
                <button
                  onClick={() => { addToService(mediaToServiceItem(selected, opts)); setToast(`${selected.name} added to the service`); }}
                  className="flex h-11 items-center justify-center gap-2 rounded-xl border border-line-bright text-[15px] font-semibold text-ink hover:bg-surface-4"
                >
                  <Plus className="size-5" /> Add to service
                </button>
                <button
                  onClick={() => { const on = !isBackground(selected); useMediaStore.getState().setBackground([selected.id], on); setToast(on ? "Added to the Background list" : "Taken out of the Background list"); }}
                  className="flex h-10 items-center justify-center gap-2 rounded-xl text-[14px] font-semibold text-ink-muted hover:bg-surface-4 hover:text-ink"
                >
                  <Layers className="size-4" /> {isBackground(selected) ? "In backgrounds (remove)" : "Add to backgrounds"}
                </button>
                {selected.kind === "image" && (
                  <button
                    onClick={() => { const isLogo = logo?.src === selected.path; setLogo(isLogo ? null : { src: selected.path, kind: "image" }); setToast(isLogo ? "Logo removed" : "Set as the church logo"); }}
                    className="flex h-10 items-center justify-center gap-2 rounded-xl text-[14px] font-semibold text-ink-muted hover:bg-surface-4 hover:text-ink"
                  >
                    <Church className="size-4" /> {logo?.src === selected.path ? "Stop using as the church logo" : "Use as the church logo (Logo button)"}
                  </button>
                )}
                {toast && (
                  <p role="status" className="fade-in flex items-center gap-2 rounded-lg bg-success/10 px-3 py-2 text-[13px] font-medium text-success">
                    <Check className="size-4" /> {toast}
                  </p>
                )}
                {confirmDelete ? (
                  <div className="flex items-center gap-2 rounded-lg bg-danger/10 px-3 py-2 text-[13px] text-ink">
                    <span className="flex-1">Delete “{selected.name}” from WorshipHQ?</span>
                    <button onClick={() => { remove(selected.id); setSelectedId(null); }} className="rounded-md bg-danger px-2.5 py-1 font-semibold text-white">Delete</button>
                    <button onClick={() => setConfirmDelete(false)} className="rounded-md px-2 py-1 font-semibold text-ink-muted hover:bg-surface-4">Keep</button>
                  </div>
                ) : (
                  <button onClick={() => setConfirmDelete(true)} className="flex h-9 items-center justify-center gap-2 rounded-lg text-[13px] font-semibold text-ink-faint hover:bg-danger/10 hover:text-danger">
                    <Trash2 className="size-4" /> Delete
                  </button>
                )}
              </div>
            </>
          )}
        </section>
        )}

        {liveMedia && (
          <section className="rounded-xl border border-line bg-surface-2 p-3 shadow-sm">
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-[15px] font-semibold text-ink">On screen now</h3>
              <span className="text-[12px] font-semibold text-danger">● Live</span>
            </div>
            <SlidePreview slide={currentSlide} highlight="live" />
            {liveMedia.kind === "video" && (
              <div className="mt-2 grid grid-cols-3 gap-2">
                <VideoButton onClick={() => controlVideo("play")}><Play className="size-4" /> Play</VideoButton>
                <VideoButton onClick={() => controlVideo("pause")}><Pause className="size-4" /> Pause</VideoButton>
                <VideoButton onClick={() => controlVideo("restart")}><RotateCcw className="size-4" /> Restart</VideoButton>
              </div>
            )}
            <button onClick={goClear} className="mt-2 flex h-10 w-full items-center justify-center gap-2 rounded-lg text-[14px] font-semibold text-ink-muted hover:bg-surface-4 hover:text-ink">
              <MonitorOff className="size-4" /> Take it off the screen
            </button>
          </section>
        )}
      </div>

      {menu.element}
      {dragOver && (
        <div className="pointer-events-none absolute inset-3 z-40 grid place-items-center rounded-2xl border-4 border-dashed border-primary bg-primary-soft/80">
          <div className="text-center">
            <Upload className="mx-auto size-12 text-primary-bright" />
            <p className="mt-2 text-[20px] font-bold text-primary-bright">Drop to add to WorshipHQ</p>
          </div>
        </div>
      )}
    </div>
  );
}

function Thumb({ item, live }: { item: MediaItem; live: boolean }) {
  const ring = live ? "ring-2 ring-danger" : "ring-1 ring-line";
  const playing = useAudioStore((a) => a.trackId === item.id && a.playing);
  return (
    <div className={`relative aspect-video overflow-hidden rounded-md bg-ink ${ring}`}>
      {item.kind === "audio" ? (
        <div className={`grid h-full w-full place-items-center ${playing ? "bg-primary" : "bg-gradient-to-br from-primary-dim to-ink"}`}>
          <Music2 className={`size-10 text-white ${playing ? "live-dot" : ""}`} />
        </div>
      ) : item.kind === "image" ? (
        <MediaThumb path={item.path} kind="image" />
      ) : (
        <>
          <MediaThumb path={item.path} kind="video" />
          <span className="absolute bottom-1.5 left-1.5 grid size-6 place-items-center rounded-full bg-black/60 text-white">
            <Play className="size-3.5" />
          </span>
        </>
      )}
    </div>
  );
}

function Choice({ label, value, options, onChange }: { label: string; value: string; options: [string, string][]; onChange: (v: string) => void }) {
  return (
    <div>
      <div className="mb-1.5 text-[13px] font-medium text-ink-muted">{label}</div>
      <div className="grid gap-1 rounded-lg bg-surface-4 p-1" style={{ gridTemplateColumns: `repeat(${options.length}, 1fr)` }}>
        {options.map(([v, text]) => (
          <button
            key={v}
            onClick={() => onChange(v)}
            aria-pressed={value === v}
            className={`rounded-md py-1.5 text-[13px] font-medium ${value === v ? "bg-surface-2 font-semibold text-primary-bright shadow-sm" : "text-ink-muted hover:text-ink"}`}
          >
            {text}
          </button>
        ))}
      </div>
    </div>
  );
}

function VideoButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button onClick={onClick} className="flex h-10 items-center justify-center gap-1.5 rounded-lg bg-surface-4 text-[13px] font-semibold text-ink hover:bg-surface-5">
      {children}
    </button>
  );
}

/** Plays an audio track through this computer's sound output (usually the church sound desk). */
function AudioPanel({ item, onRename, onDelete }: { item: MediaItem; onRename: (n: string) => void; onDelete: () => void }) {
  const a = useAudioStore();
  const mine = a.trackId === item.id;
  return (
    <section className="rounded-xl border border-line bg-surface-2 p-3 shadow-sm">
      <input value={item.name} onChange={(e) => onRename(e.target.value)} aria-label="Name"
        className="mb-1 w-full rounded-md bg-transparent px-1 text-[16px] font-bold text-ink outline-none hover:bg-surface-4 focus:bg-surface-4" />
      <p className="mb-3 px-1 text-[12px] text-ink-muted">Audio{item.size ? ` · ${formatBytes(item.size)}` : ""} · plays through this computer's speakers or sound desk</p>
      <div className={`grid aspect-video place-items-center rounded-lg ${mine && a.playing ? "bg-primary" : "bg-gradient-to-br from-primary-dim to-ink"}`}>
        <Music2 className="size-14 text-white" />
      </div>
      <input type="range" min={0} max={mine ? a.duration || 0 : 0} step={0.1} value={mine ? a.position : 0} onChange={(e) => mine && a.seek(Number(e.target.value))} className="mt-3 w-full accent-[var(--color-primary)]" aria-label="Position" />
      <div className="flex justify-between text-[12px] font-mono text-ink-muted"><span>{formatTime(mine ? a.position : 0)}</span><span>{formatTime(mine ? a.duration : 0)}</span></div>
      <div className="mt-2 grid grid-cols-3 gap-2">
        <button onClick={() => (mine ? a.toggle() : a.play({ id: item.id, name: item.name, path: item.path }))} className="flex h-11 items-center justify-center gap-1.5 rounded-xl bg-primary text-[14px] font-bold text-white hover:bg-primary-bright">
          {mine && a.playing ? <><Pause className="size-4" /> Pause</> : <><Play className="size-4" /> Play</>}
        </button>
        <button onClick={a.stop} disabled={!mine} className="flex h-11 items-center justify-center gap-1.5 rounded-xl bg-surface-4 text-[14px] font-semibold text-ink hover:bg-surface-5 disabled:text-ink-faint"><StopIcon className="size-4" /> Stop</button>
        <button onClick={() => a.fadeOut()} disabled={!mine || !a.playing} className="h-11 rounded-xl bg-surface-4 text-[14px] font-semibold text-ink hover:bg-surface-5 disabled:text-ink-faint">Fade out</button>
      </div>
      <div className="mt-3 flex items-center gap-3">
        <Volume2 className="size-4 text-ink-muted" />
        <input type="range" min={0} max={1} step={0.05} value={a.volume} onChange={(e) => a.setVolume(Number(e.target.value))} className="flex-1 accent-[var(--color-primary)]" aria-label="Volume" />
        <button onClick={() => a.setLoop(!a.loop)} aria-pressed={a.loop} title="Repeat" className={`grid size-9 place-items-center rounded-lg ${a.loop ? "bg-primary text-white" : "bg-surface-4 text-ink-muted"}`}><Repeat className="size-4" /></button>
      </div>
      <button onClick={() => a.addToPlaylist({ id: item.id, name: item.name, path: item.path })}
        className="mt-3 flex h-9 w-full items-center justify-center gap-2 rounded-lg border border-line-bright text-[13px] font-semibold text-ink hover:bg-surface-4">
        <Plus className="size-4" /> Add to the playlist
      </button>
      <Playlist />
      <button onClick={onDelete} className="mt-3 flex h-9 w-full items-center justify-center gap-2 rounded-lg text-[13px] font-semibold text-ink-faint hover:bg-danger/10 hover:text-danger"><Trash2 className="size-4" /> Delete</button>
    </section>
  );
}

/** Walk-in or background music: tracks one after another, each fading into the next. */
function Playlist() {
  const a = useAudioStore();
  if (!a.playlist.length) return null;
  return (
    <div className="mt-3 rounded-lg border border-line p-2">
      <div className="mb-1.5 flex items-center gap-2">
        <span className="flex-1 text-[13px] font-bold text-ink">Playlist · {a.playlist.length}</span>
        <button onClick={a.clearPlaylist} className="text-[12px] font-semibold text-ink-muted hover:text-danger">Clear</button>
      </div>
      {a.playlist.map((t, i) => (
        <div key={i} className={`flex items-center gap-2 rounded px-1.5 py-1 text-[13px] ${a.trackId === t.id && a.playing ? "bg-primary-soft font-semibold text-primary-bright" : "text-ink"}`}>
          <span className="w-4 text-right text-[11px] text-ink-faint">{i + 1}</span>
          <button onClick={() => a.playPlaylist(i)} className="min-w-0 flex-1 truncate text-left hover:underline">{t.name}</button>
          <button onClick={() => a.removeFromPlaylist(i)} aria-label="Remove" className="text-ink-faint hover:text-danger"><X className="size-3.5" /></button>
        </div>
      ))}
      <div className="mt-2 flex items-center gap-2 text-[12px] text-ink-muted">
        Fade between songs
        <input type="range" min={0} max={10} value={a.crossfade} onChange={(e) => a.setCrossfade(Number(e.target.value))} className="flex-1 accent-[var(--color-primary)]" />
        <span className="w-6 text-right">{a.crossfade}s</span>
      </div>
      <div className="mt-2 grid grid-cols-2 gap-2">
        <button onClick={() => a.playPlaylist(0)} className="flex h-9 items-center justify-center gap-1.5 rounded-lg bg-primary text-[13px] font-bold text-white hover:bg-primary-bright"><Play className="size-4" /> Play all</button>
        <button onClick={a.nextTrack} disabled={!a.playing} className="h-9 rounded-lg bg-surface-4 text-[13px] font-semibold text-ink hover:bg-surface-5 disabled:text-ink-faint">Next song</button>
      </div>
    </div>
  );
}
