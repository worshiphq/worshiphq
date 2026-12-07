import { useEffect, useState } from "react";
import { Pause, Play, RotateCcw, Volume2, VolumeX } from "lucide-react";
import { controlVideo } from "../lib/media-slides";

/** What the projector tells us about the video it is playing. */
interface MediaStatus {
  time: number;
  duration: number;
  paused: boolean;
  muted: boolean;
  /** The clip's own trimmed start / end (0 = from the start / to the end). */
  start: number;
  end: number;
}

const mmss = (t: number) => `${Math.floor(t / 60)}:${String(Math.max(0, Math.floor(t % 60))).padStart(2, "0")}`;

/**
 * Full controls for the video that is live on the projector: play/pause, a bar to drag through it,
 * sound on/off and restart. The bar follows the projector's real position, and dragging it moves the
 * actual screen. Shown in Live and Media when a video is on screen.
 */
export function LiveVideoControls() {
  const [st, setSt] = useState<MediaStatus | null>(null);
  // While the operator is dragging, show where they are dragging to (not the live position).
  const [dragTo, setDragTo] = useState<number | null>(null);

  useEffect(() => {
    if (!(window as any).__TAURI_INTERNALS__) return;
    let un: (() => void) | undefined;
    let cancelled = false;
    import("@tauri-apps/api/event").then(async ({ listen }) => {
      const u = await listen<string>("media-status", (e) => {
        try { setSt(JSON.parse(e.payload) as MediaStatus); } catch { /* ignore bad data */ }
      });
      if (cancelled) u(); else un = u;
    });
    return () => { cancelled = true; un?.(); };
  }, []);

  const from = st?.start ?? 0;
  const end = st && st.end && st.end > from ? st.end : st?.duration ?? 0;
  const pos = dragTo ?? st?.time ?? from;
  const paused = st?.paused ?? true;
  const muted = st?.muted ?? false;

  const commitSeek = (t: number) => { controlVideo(`seek:${t}`); setDragTo(null); };

  return (
    <div className="mt-2 rounded-lg bg-surface-4 p-2">
      <div className="flex items-center gap-2">
        <button
          onClick={() => controlVideo(paused ? "play" : "pause")}
          aria-label={paused ? "Play" : "Pause"}
          className="grid size-9 shrink-0 place-items-center rounded-lg bg-surface-2 text-ink hover:bg-surface-5"
        >
          {paused ? <Play className="ml-0.5 size-4" /> : <Pause className="size-4" />}
        </button>
        <input
          type="range"
          min={from}
          max={end || 1}
          step={0.1}
          value={Math.min(Math.max(pos, from), end || 1)}
          aria-label="Position in the video"
          onChange={(e) => setDragTo(Number(e.target.value))}
          onMouseUp={(e) => commitSeek(Number((e.target as HTMLInputElement).value))}
          onTouchEnd={(e) => commitSeek(Number((e.target as HTMLInputElement).value))}
          onKeyUp={(e) => commitSeek(Number((e.target as HTMLInputElement).value))}
          className="h-1.5 min-w-0 flex-1 accent-[var(--color-primary)]"
        />
        <span className="shrink-0 text-[11px] tabular-nums text-ink-muted">
          {mmss(Math.max(0, pos - from))} / {mmss(Math.max(0, end - from))}
        </span>
        <button
          onClick={() => controlVideo(muted ? "unmute" : "mute")}
          aria-label={muted ? "Sound on" : "Sound off"}
          title={muted ? "Sound is off. Click to turn it on." : "Sound is on. Click to mute."}
          className="grid size-9 shrink-0 place-items-center rounded-lg bg-surface-2 text-ink hover:bg-surface-5"
        >
          {muted ? <VolumeX className="size-4" /> : <Volume2 className="size-4" />}
        </button>
        <button
          onClick={() => controlVideo("restart")}
          aria-label="Restart"
          title="Start again from the beginning"
          className="grid size-9 shrink-0 place-items-center rounded-lg bg-surface-2 text-ink hover:bg-surface-5"
        >
          <RotateCcw className="size-4" />
        </button>
      </div>
    </div>
  );
}
