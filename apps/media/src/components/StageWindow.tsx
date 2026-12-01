import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { formatCountdown } from "./SlideCanvas";
import { ProjectionWindow } from "./ProjectionWindow";

/** What the operator's app sends to the stage display. */
export interface StageState {
  current: { text: string; label: string; chords?: string } | null;
  next: { text: string; label: string; chords?: string } | null;
  message: string;
  timerTo: number | null;
  black: boolean;
  /** "mirror" (or missing): the same picture as the projector. "stage": words now, next, clock. */
  mode?: "mirror" | "stage";
}

/**
 * The confidence monitor for the preacher, singers and band: the words on screen now, what comes next,
 * the time, a countdown and messages from the operator. Big, high-contrast text for reading from a distance.
 */
export function StageWindow() {
  const [state, setState] = useState<StageState | null>(null);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(t);
  }, []);

  useEffect(() => {
    let off: (() => void) | undefined;
    (async () => {
      try {
        const { listen } = await import("@tauri-apps/api/event");
        const { invoke } = await import("@tauri-apps/api/core");
        off = await listen<string>("stage-update", (e) => { try { setState(JSON.parse(e.payload)); } catch { /* ignore */ } });
        const saved = await invoke<string | null>("get_stage_state");
        if (saved) setState(JSON.parse(saved));
      } catch { /* browser preview */ }
    })();
    return () => off?.();
  }, []);

  // Chord charts show when the song has them (press C on the stage screen to switch them off and on).
  const [showChords, setShowChords] = useState(true);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key.toLowerCase() === "c") setShowChords((v) => !v); };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, []);
  const clock = new Date(now).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const remaining = state?.timerTo ? state.timerTo - now : null;

  // Same as the projector; a message (or countdown) from the operator still shows across the top.
  if (state?.mode !== "stage") {
    return (
      <div className="relative h-screen w-screen overflow-hidden bg-black">
        <ProjectionWindow mirror />
        {(state?.message || remaining !== null) && (
          <div className="pointer-events-none absolute inset-x-0 top-0 flex items-center justify-center gap-[2vw] p-[1.5vw]" style={{ fontFamily: "'Segoe UI', sans-serif" }}>
            {state?.message && <div className="rounded-[1vw] bg-[#dc2626] px-[2vw] py-[0.8vw] text-[3vw] font-bold text-white shadow-2xl">{state.message}</div>}
            {remaining !== null && <div className={`rounded-[1vw] bg-black/70 px-[1.5vw] py-[0.8vw] text-[3vw] font-bold ${remaining > 60_000 ? "text-[#facc15]" : "text-[#f87171]"}`}>{formatCountdown(remaining)}</div>}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="flex h-screen w-screen cursor-none flex-col bg-black p-[2vw] text-white" style={{ fontFamily: "'Segoe UI', sans-serif" }}>
      <div className="flex items-center justify-between text-[3.2vw] font-bold leading-none">
        <span className="text-white/90">{clock}</span>
        {remaining !== null && (
          <span className={remaining > 60_000 ? "text-[#facc15]" : "text-[#f87171]"}>{formatCountdown(remaining)}</span>
        )}
      </div>

      {state?.message && (
        <div className="mt-[1.5vw] rounded-[1vw] bg-[#dc2626] px-[2vw] py-[1vw] text-center text-[3vw] font-bold">{state.message}</div>
      )}

      <div className="mt-[1.5vw] flex min-h-0 flex-[3] flex-col rounded-[1vw] border-[0.3vw] border-[#16a34a] p-[1.5vw]">
        <div className="mb-[0.6vw] text-[1.6vw] font-semibold uppercase tracking-wide text-[#4ade80]">
          Now {state?.current?.label ? `· ${state.current.label}` : ""} {state?.black ? "· SCREEN IS BLACK" : ""}
        </div>
        {state?.current?.chords && showChords ? (
          // Music stand: the chord chart for this part (chords above the words, lined up).
          <Fit max={2.6} deps={[state.current.chords]} className="min-h-0 flex-1 overflow-hidden whitespace-pre font-bold leading-[1.25]" style={{ fontFamily: "Consolas, 'Courier New', monospace" }}>
            {state.current.chords.split("\n").map((line, i) => (
              <div key={i} className={isChordLine(line) ? "text-[#facc15]" : "text-white"}>{line || " "}</div>
            ))}
          </Fit>
        ) : (
          <Fit max={4} deps={[state?.current?.text]} className="min-h-0 flex-1 overflow-hidden whitespace-pre-line font-bold leading-[1.2]">
            {state?.current?.text || <span className="text-white/40">Nothing on screen</span>}
          </Fit>
        )}
      </div>

      <div className="mt-[1.2vw] flex min-h-0 flex-[2] flex-col rounded-[1vw] border-[0.3vw] border-white/25 p-[1.5vw]">
        <div className="mb-[0.6vw] text-[1.6vw] font-semibold uppercase tracking-wide text-[#facc15]">
          Next {state?.next?.label ? `· ${state.next.label}` : ""}
        </div>
        <Fit max={2.8} min={0.9} deps={[state?.next?.text]} className="min-h-0 flex-1 overflow-hidden whitespace-pre-line font-semibold leading-[1.2] text-white/75">
          {state?.next?.text || <span className="text-white/30">—</span>}
        </Fit>
      </div>
    </div>
  );
}

/** Words that get smaller until they fit their box, so the last lines are never cut off. */
function Fit({ max, min = 1.4, className, style, children, deps }: { max: number; min?: number; className: string; style?: React.CSSProperties; children: React.ReactNode; deps: unknown[] }) {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState(max);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = () => {
      let s = max;
      el.style.fontSize = `${s}vw`;
      while (s > min && (el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1)) {
        s = Math.max(min, s - 0.2);
        el.style.fontSize = `${s}vw`;
      }
      setSize(s);
    };
    fit();
    // Fit again whenever the box changes size: a message or countdown appearing makes it smaller.
    let lastH = el.clientHeight, lastW = el.clientWidth;
    const ro = new ResizeObserver(() => {
      if (el.clientHeight === lastH && el.clientWidth === lastW) return;
      lastH = el.clientHeight; lastW = el.clientWidth;
      fit();
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [max, min, ...deps]); // eslint-disable-line react-hooks/exhaustive-deps
  return <div ref={ref} className={className} style={{ ...style, fontSize: `${size}vw` }}>{children}</div>;
}

/** A line of chords (G  D/F#  Em7  Csus2…) rather than words. */
function isChordLine(line: string): boolean {
  const tokens = line.trim().split(/\s+/).filter(Boolean);
  return tokens.length > 0 && tokens.every((t) => /^[A-G][#b]?(m|maj|min|dim|aug|sus|add)?\d*(\/[A-G][#b]?)?$/.test(t) || /^[|:x\d.-]+$/.test(t));
}
