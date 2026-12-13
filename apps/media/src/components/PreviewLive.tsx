import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronsRight, Highlighter, MonitorPlay, Timer } from "lucide-react";
import type { Slide } from "../types";
import { useShowStore, type SlideSet } from "../stores/show-store";
import { useProjectionStore } from "../stores/projection-store";
import { SlidePreview } from "./SlidePreview";
import { partColor } from "../lib/part-colors";
import { plainText, wordSpans } from "../lib/rich-text";
import { useScreenShape } from "../lib/screen-shape";

/** The first words of a slide, for the slide lists. */
function firstWords(s: Slide): string {
  if (s.media) return s.media.kind === "video" ? "Video" : "Picture";
  const t = plainText(s.content.primaryText ?? "").trim();
  return t ? t.split("\n").slice(0, 2).join(" / ") : s.background ? "Background" : s.label ?? "";
}

/**
 * Preview and Live side by side, always on top, like EasyWorship 2009.
 * Preview: click a slide to look at it, Enter or double-click to send it live.
 * Live: click a slide and it is on the screen.
 */
export function PreviewLive() {
  const { preview, live, setPreviewIndex, sendPreviewLive, liveGo } = useShowStore();
  const { currentSlide, isLive, isBlack, textCleared } = useProjectionStore();
  // Show the Live panel exactly as the screen looks: when the words are cleared, the preview drops them too.
  const onScreen = isLive && !isBlack ? (textCleared && currentSlide ? { ...currentSlide, hideText: true } : currentSlide) : null;

  return (
    <div className="grid h-[clamp(210px,34vh,380px)] shrink-0 grid-cols-2 gap-3 border-b border-line bg-surface px-3 py-2.5">
      <Panel
        kind="preview"
        set={preview}
        screen={preview ? preview.slides[preview.index] : null}
        empty="Click a song, verse, picture or background to see it here"
        onPick={setPreviewIndex}
        onSend={(i) => sendPreviewLive(i)}
      />
      <Panel
        kind="live"
        set={live}
        screen={onScreen}
        empty={isBlack ? "Black screen" : "Nothing on the screen"}
        note={isBlack ? "BLACK" : textCleared ? "WORDS CLEARED" : undefined}
        onPick={liveGo}
        onSend={liveGo}
      />
    </div>
  );
}

/** Timed slides: the Live list moves on by itself (for slideshows, announcements, songs with a backing track). */
function AutoAdvance() {
  const { auto, setAuto } = useShowStore();
  return (
    <span className="flex items-center gap-1 text-[11px] text-ink-muted" title="Move to the next slide by itself">
      <Timer className={`size-3.5 ${auto.seconds ? "text-danger" : ""}`} />
      <select value={auto.seconds} onChange={(e) => setAuto({ ...auto, seconds: Number(e.target.value) })}
        className={`h-6 rounded border px-0.5 text-[11px] ${auto.seconds ? "border-danger/50 bg-danger/10 font-bold text-danger" : "border-line-bright bg-surface-2"}`}>
        <option value={0}>Manual</option>
        {[3, 5, 8, 10, 15, 20, 30, 60].map((n) => <option key={n} value={n}>Every {n}s</option>)}
      </select>
      {auto.seconds > 0 && (
        <label className="flex items-center gap-0.5"><input type="checkbox" checked={auto.loop} onChange={(e) => setAuto({ ...auto, loop: e.target.checked })} className="size-3 accent-[var(--color-danger)]" />Loop</label>
      )}
    </span>
  );
}

/**
 * Highlight words of the Bible verse on screen, so the pastor can stress them. Click a word, or drag across
 * several; click a highlighted word to take it off. It shows on the screen at once.
 */
function LiveHighlight() {
  const slide = useProjectionStore((s) => (s.isLive && !s.isBlack ? s.currentSlide : null));
  const setMarks = useProjectionStore((s) => s.setMarks);
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState({ top: 0, right: 0 });
  const box = useRef<HTMLDivElement>(null);
  const drag = useRef<{ from: number; on: boolean; base: number[] } | null>(null);
  const text = slide && slide.type === "scripture" && !slide.media ? plainText(slide.content.primaryText ?? "") : "";
  const words = useMemo(() => wordSpans(text).map(([a, b]) => text.slice(a, b)), [text]);
  const marks = slide?.marks ?? [];

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    const up = () => { drag.current = null; };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", esc);
    window.addEventListener("pointerup", up);
    return () => { window.removeEventListener("mousedown", close); window.removeEventListener("keydown", esc); window.removeEventListener("pointerup", up); };
  }, [open]);
  useEffect(() => { if (!words.length) setOpen(false); }, [words.length]);
  if (!words.length) return null;

  /** Words from..to on (or off), on top of what was highlighted when the drag began. */
  const apply = (from: number, to: number, on: boolean, base: number[]) => {
    const [a, b] = from <= to ? [from, to] : [to, from];
    const range = Array.from({ length: b - a + 1 }, (_, k) => a + k);
    setMarks(on ? [...base, ...range] : base.filter((i) => i < a || i > b));
  };

  return (
    <div ref={box} className="relative">
      <button onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setAt({ top: r.bottom + 4, right: Math.max(8, window.innerWidth - r.right) }); setOpen((o) => !o); }} title="Highlight words of the verse on the screen, for the pastor to stress"
        className={`flex h-6 items-center gap-1 rounded-md px-2 text-[11px] font-bold ${marks.length ? "bg-[#facc15] text-[#111827]" : open ? "bg-primary-soft text-primary-bright" : "text-ink-muted hover:bg-surface-4 hover:text-ink"}`}>
        <Highlighter className="size-3.5" /> Highlight{marks.length ? ` (${marks.length})` : ""}
      </button>
      {open && (
        <div style={{ top: at.top, right: at.right }} className="fixed z-[70] w-[min(460px,80vw)] rounded-xl border border-line-bright bg-surface-2 p-3 shadow-[0_16px_40px_rgba(15,23,42,0.25)]">
          <p className="mb-2 text-[12px] text-ink-muted">Click a word, or drag across words, to highlight them on the screen now. Click again to take it off.</p>
          <div className="max-h-[40vh] select-none overflow-y-auto text-[15px] leading-[1.9] text-ink" style={{ touchAction: "none" }}>
            {words.map((w, i) => {
              const on = marks.includes(i);
              return (
                <span key={i}>
                  <span role="button" tabIndex={0} aria-pressed={on}
                    onPointerDown={(e) => { e.preventDefault(); const turnOn = !on; drag.current = { from: i, on: turnOn, base: marks }; apply(i, i, turnOn, marks); }}
                    onPointerEnter={() => { const d = drag.current; if (d) apply(d.from, i, d.on, d.base); }}
                    onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); apply(i, i, !on, marks); } }}
                    className={`cursor-pointer rounded px-0.5 ${on ? "bg-[#facc15] text-[#111827]" : "hover:bg-surface-4"}`}>{w}</span>{" "}
                </span>
              );
            })}
          </div>
          <div className="mt-2 flex justify-end gap-2">
            <button onClick={() => setMarks(words.map((_, i) => i))} className="h-8 rounded-lg px-3 text-[13px] font-semibold text-ink-muted hover:bg-surface-4 hover:text-ink">All</button>
            <button onClick={() => setMarks([])} disabled={!marks.length} className="h-8 rounded-lg bg-surface-4 px-3 text-[13px] font-semibold text-ink hover:bg-surface-5 disabled:opacity-40">Take off the highlight</button>
          </div>
        </div>
      )}
    </div>
  );
}

function Panel({ kind, set, screen, empty, note, onPick, onSend }: {
  kind: "preview" | "live";
  set: SlideSet | null;
  screen: Slide | null;
  empty: string;
  note?: string;
  onPick: (i: number) => void;
  onSend: (i: number) => void;
}) {
  const shape = useScreenShape((s) => s.shape);
  const listRef = useRef<HTMLDivElement>(null);
  const isLivePanel = kind === "live";
  useEffect(() => {
    listRef.current?.querySelector(`[data-i="${set?.index ?? 0}"]`)?.scrollIntoView({ block: "nearest" });
  }, [set?.index, set?.slides]);

  return (
    <section className={`flex min-h-0 min-w-0 flex-col overflow-hidden rounded-xl border bg-surface-2 shadow-sm ${isLivePanel ? "border-danger/40" : "border-line"}`}>
      <div className={`flex shrink-0 items-center gap-2 border-b px-3 py-1.5 ${isLivePanel ? "border-danger/20 bg-danger/5" : "border-line bg-surface-4/50"}`}>
        <span className={`rounded px-1.5 py-0.5 text-[11px] font-black uppercase tracking-wider ${isLivePanel ? "bg-danger text-white" : "bg-primary text-white"}`}>{isLivePanel ? "Live" : "Preview"}</span>
        <span className="min-w-0 flex-1 truncate text-[13px] font-semibold text-ink">{set?.title ?? ""}</span>
        {note && <span className="rounded bg-ink px-1.5 py-0.5 text-[10px] font-bold text-white">{note}</span>}
        {isLivePanel && <LiveHighlight />}
        {isLivePanel && <AutoAdvance />}
        {!isLivePanel && set && (
          <button onClick={() => onSend(set.index)} title="Send to the screen (Enter)"
            className="flex h-7 items-center gap-1 rounded-md bg-danger px-2.5 text-[12px] font-bold text-white hover:brightness-110">
            Go live <ChevronsRight className="size-4" />
          </button>
        )}
      </div>
      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] gap-2 p-2">
        <div className="flex min-h-0 items-start justify-center">
          <div className="max-h-full w-full" style={{ aspectRatio: `${shape.w} / ${shape.h}` }} onDoubleClick={() => set && !isLivePanel && onSend(set.index)}>
            <SlidePreview slide={screen} placeholder={empty} playable={!isLivePanel} highlight={isLivePanel && screen ? "live" : undefined} />
          </div>
        </div>
        <div
          ref={listRef}
          tabIndex={0}
          data-panel={kind}
          onKeyDown={(e) => {
            if (!set) return;
            if (e.key === "ArrowDown" || e.key === "ArrowRight") { e.preventDefault(); isLivePanel ? onSend(Math.min(set.slides.length - 1, set.index + 1)) : onPick(Math.min(set.slides.length - 1, set.index + 1)); }
            else if (e.key === "ArrowUp" || e.key === "ArrowLeft") { e.preventDefault(); isLivePanel ? onSend(Math.max(0, set.index - 1)) : onPick(Math.max(0, set.index - 1)); }
            else if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); onSend(set.index); }
          }}
          className="min-h-0 overflow-y-auto rounded-md border border-line bg-surface-4/30 outline-none focus:border-primary"
        >
          {!set ? (
            <p className="p-3 text-center text-[12px] text-ink-faint">{isLivePanel ? "What is on the screen appears here." : "Nothing in preview."}</p>
          ) : (
            set.slides.map((s, i) => {
              const on = i === set.index;
              return (
                <div
                  key={i}
                  data-i={i}
                  onClick={() => (isLivePanel ? onSend(i) : onPick(i))}
                  onDoubleClick={() => onSend(i)}
                  className={`flex cursor-pointer select-none items-start gap-2 border-b border-line/60 px-2 py-1.5 text-[12px] last:border-0 ${
                    on ? (isLivePanel ? "bg-danger text-white" : "bg-primary text-white") : "text-ink hover:bg-surface-2"
                  }`}
                >
                  {partColor(s.label) && <span className="w-1 shrink-0 self-stretch rounded-full" style={{ background: partColor(s.label)! }} />}
                  <span className={`w-5 shrink-0 text-right font-mono ${on ? "text-white/80" : "text-ink-faint"}`}>{i + 1}</span>
                  <span className="min-w-0 flex-1">
                    {s.label && <span className={`block truncate text-[10px] font-bold uppercase tracking-wide ${on ? "text-white/80" : "text-ink-muted"}`}>{s.label}</span>}
                    <span className="line-clamp-2">{firstWords(s)}</span>
                  </span>
                  {!isLivePanel && !on && <MonitorPlay className="mt-0.5 size-3.5 shrink-0 opacity-0" />}
                </div>
              );
            })
          )}
        </div>
      </div>
    </section>
  );
}
