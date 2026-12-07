import { useEffect, useRef, useState, useCallback } from "react";
import { X, Play, Pause, Scissors, SplitSquareHorizontal, Save, TrendingUp, TrendingDown, Maximize2, RotateCcw, Check, Loader2 } from "lucide-react";
import { useRecorderStore, formatClock, type ExportFormat } from "../stores/recorder-store";

/**
 * A light sermon-recording editor: see the waveform, drag to select a part, trim to it,
 * fade the start or end in/out, and even out the volume. All in memory until you press Apply.
 */
export function RecorderEditor({ id, onClose }: { id: string; onClose: () => void }) {
  const rec = useRecorderStore((s) => s.recordings.find((r) => r.id === id));
  const { replace, saveAs } = useRecorderStore();

  const bufRef = useRef<Float32Array | null>(null);   // working samples
  const origRef = useRef<Float32Array | null>(null);  // the untouched original, for Reset
  const rateRef = useRef(48000);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const [ready, setReady] = useState(false);
  const [version, setVersion] = useState(0);          // bumps to force a redraw
  const [sel, setSel] = useState<[number, number] | null>(null); // selection as fractions 0..1
  const [playing, setPlaying] = useState(false);
  const [head, setHead] = useState(0);                // playhead fraction 0..1
  const [busy, setBusy] = useState<ExportFormat | null>(null);
  const [dirty, setDirty] = useState(false);

  const actxRef = useRef<AudioContext | null>(null);
  const srcRef = useRef<AudioBufferSourceNode | null>(null);
  const rafRef = useRef(0);
  const playStartRef = useRef(0);
  const playOffsetRef = useRef(0);

  // Load PCM for this recording once.
  useEffect(() => {
    let alive = true;
    useRecorderStore.getState().decode(id).then((res) => {
      if (!alive || !res) { if (alive) setReady(true); return; }
      origRef.current = res.data;
      bufRef.current = res.data.slice();
      rateRef.current = res.rate;
      setReady(true);
      setVersion((v) => v + 1);
    });
    return () => { alive = false; stopPlayback(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const draw = useCallback(() => {
    const cv = canvasRef.current, data = bufRef.current;
    if (!cv) return;
    const ctx = cv.getContext("2d");
    if (!ctx) return;
    const w = cv.width, h = cv.height, mid = h / 2;
    ctx.clearRect(0, 0, w, h);
    // selection band
    if (sel) {
      ctx.fillStyle = "rgba(94,234,212,0.14)";
      ctx.fillRect(sel[0] * w, 0, (sel[1] - sel[0]) * w, h);
    }
    // waveform
    if (data && data.length) {
      ctx.fillStyle = "#5eead4";
      const step = data.length / w;
      for (let x = 0; x < w; x++) {
        let min = 1, max = -1;
        const s0 = Math.floor(x * step), s1 = Math.min(data.length, Math.floor((x + 1) * step));
        for (let i = s0; i < s1; i++) { const v = data[i]; if (v < min) min = v; if (v > max) max = v; }
        const y0 = mid - max * mid * 0.92, y1 = mid - min * mid * 0.92;
        ctx.fillRect(x, y0, 1, Math.max(1, y1 - y0));
      }
    }
    // selection edge handles — grab these to crop in from the start or the end
    if (sel) {
      ctx.fillStyle = "#5eead4";
      for (const f of sel) {
        const x = f * w;
        ctx.fillRect(x - 1.5, 0, 3, h);
        ctx.fillRect(x - 4, mid - 14, 8, 28); // a chunkier grip in the middle
      }
    }
    // playhead
    ctx.fillStyle = "#f8fafc";
    ctx.fillRect(head * w - 1, 0, 2, h);
  }, [sel, head, version]);

  useEffect(() => { draw(); }, [draw]);

  function stopPlayback() {
    cancelAnimationFrame(rafRef.current);
    try { srcRef.current?.stop(); } catch { /* ignore */ }
    srcRef.current = null;
    setPlaying(false);
  }

  function play() {
    const data = bufRef.current, sr = rateRef.current;
    if (!data) return;
    if (playing) { stopPlayback(); return; }
    const actx = actxRef.current ?? (actxRef.current = new AudioContext());
    const from = head >= 0.999 ? 0 : head;
    const startSample = Math.floor(from * data.length);
    const buf = actx.createBuffer(1, data.length - startSample, sr);
    buf.copyToChannel(data.slice(startSample), 0);
    const src = actx.createBufferSource();
    src.buffer = buf; src.connect(actx.destination);
    src.onended = () => { if (srcRef.current === src) stopPlayback(); };
    src.start();
    srcRef.current = src;
    playStartRef.current = actx.currentTime;
    playOffsetRef.current = from;
    setPlaying(true);
    const tick = () => {
      const el = (actxRef.current!.currentTime - playStartRef.current);
      const total = data.length / sr;
      const f = Math.min(1, playOffsetRef.current + el / total);
      setHead(f);
      if (f < 1) rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
  }

  // Selecting by dragging on the canvas; the two edges of a selection can be grabbed and moved in.
  const drag = useRef<"new" | "left" | "right" | null>(null);
  const dragFrom = useRef<number | null>(null);
  const EDGE = 0.012; // how close to an edge counts as grabbing that handle
  function frac(e: React.MouseEvent) {
    const r = canvasRef.current!.getBoundingClientRect();
    return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
  }
  function onDown(e: React.MouseEvent) {
    stopPlayback();
    const x = frac(e);
    if (sel && Math.abs(x - sel[0]) <= EDGE) { drag.current = "left"; return; }
    if (sel && Math.abs(x - sel[1]) <= EDGE) { drag.current = "right"; return; }
    drag.current = "new"; dragFrom.current = x; setHead(x); setSel(null);
  }
  function onMove(e: React.MouseEvent) {
    if (!drag.current) return;
    const x = frac(e);
    if (drag.current === "new") {
      const a = dragFrom.current!;
      if (Math.abs(x - a) > 0.004) setSel([Math.min(a, x), Math.max(a, x)]);
    } else if (sel) {
      if (drag.current === "left") setSel([Math.min(x, sel[1] - 0.002), sel[1]]);
      else setSel([sel[0], Math.max(x, sel[0] + 0.002)]);
    }
  }
  function onUp() { drag.current = null; dragFrom.current = null; }

  function commit(next: Float32Array) { bufRef.current = next; setDirty(true); setVersion((v) => v + 1); }

  function crop() {
    const data = bufRef.current; if (!data || !sel) return;
    const a = Math.floor(sel[0] * data.length), b = Math.floor(sel[1] * data.length);
    if (b - a < 2) return;
    commit(data.slice(a, b)); setSel(null); setHead(0);
  }
  // Split the recording in two at the playhead: this one keeps the first part, the second becomes a new recording.
  async function splitHere() {
    const data = bufRef.current, sr = rateRef.current; if (!data) return;
    const cut = Math.floor(head * data.length);
    if (cut < 2 || cut > data.length - 2) return;
    const before = data.slice(0, cut), after = data.slice(cut);
    await replace(id, before, sr);
    await useRecorderStore.getState().addRecording(after, sr, `${rec!.name} (2)`);
    stopPlayback(); onClose();
  }
  const [savingSel, setSavingSel] = useState(false);
  async function saveSelection() {
    const data = bufRef.current, sr = rateRef.current; if (!data || !sel) return;
    const a = Math.floor(sel[0] * data.length), b = Math.floor(sel[1] * data.length);
    if (b - a < 2) return;
    setSavingSel(true);
    try { await useRecorderStore.getState().exportSelection(data.slice(a, b), sr, `${rec!.name} clip`); }
    finally { setSavingSel(false); }
  }
  function fade(dir: "in" | "out") {
    const data = bufRef.current, sr = rateRef.current; if (!data) return;
    const out = data.slice();
    const n = Math.min(out.length, Math.floor(sr * 1.8)); // 1.8s ramp
    for (let i = 0; i < n; i++) {
      const g = i / n;
      if (dir === "in") out[i] *= g; else out[out.length - 1 - i] *= g;
    }
    commit(out);
  }
  function normalize() {
    const data = bufRef.current; if (!data) return;
    let peak = 0;
    for (let i = 0; i < data.length; i++) { const a = Math.abs(data[i]); if (a > peak) peak = a; }
    if (peak < 1e-4) return;
    const g = 0.98 / peak;
    const out = data.slice();
    for (let i = 0; i < out.length; i++) out[i] *= g;
    commit(out);
  }
  function reset() { if (origRef.current) { bufRef.current = origRef.current.slice(); setSel(null); setHead(0); setDirty(false); setVersion((v) => v + 1); } }

  async function apply() {
    if (bufRef.current) await replace(id, bufRef.current, rateRef.current);
    stopPlayback(); onClose();
  }
  async function exportAs(fmt: ExportFormat) {
    if (bufRef.current) await replace(id, bufRef.current, rateRef.current);
    setBusy(fmt);
    try { await saveAs(id, fmt); } finally { setBusy(null); }
  }

  if (!rec) return null;
  const dur = bufRef.current ? bufRef.current.length / rateRef.current : rec.seconds;
  const selDur = sel && bufRef.current ? (sel[1] - sel[0]) * (bufRef.current.length / rateRef.current) : 0;

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4" onMouseDown={onClose}>
      <div className="w-full max-w-3xl rounded-2xl border border-line bg-surface-2 p-5 shadow-2xl" onMouseDown={(e) => e.stopPropagation()}>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-[17px] font-bold text-ink">Edit · <span className="text-ink-muted">{rec.name}</span></h2>
          <button onClick={() => { stopPlayback(); onClose(); }} className="grid size-9 place-items-center rounded-lg text-ink-muted hover:bg-surface-4 hover:text-ink"><X className="size-5" /></button>
        </div>

        {!ready ? (
          <div className="grid h-40 place-items-center text-ink-muted"><Loader2 className="size-6 animate-spin" /></div>
        ) : (
          <>
            <div className="relative overflow-hidden rounded-xl border border-line bg-surface-1">
              <canvas
                ref={canvasRef} width={900} height={200}
                className="block w-full cursor-text"
                onMouseDown={onDown} onMouseMove={onMove} onMouseUp={onUp} onMouseLeave={onUp}
              />
            </div>
            <div className="mt-1.5 flex justify-between px-1 text-[12px] text-ink-faint">
              <span>{formatClock(head * dur)}</span>
              <span>{sel ? `Selected ${formatClock(selDur)} — drag the edges to adjust` : "Drag on the wave to select; or click to set the split point"}</span>
              <span>{formatClock(dur)}</span>
            </div>

            <div className="mt-4 flex flex-wrap items-center gap-2">
              <button onClick={play} className="flex h-10 items-center gap-2 rounded-lg bg-primary px-4 text-[14px] font-bold text-white hover:bg-primary-bright">
                {playing ? <Pause className="size-4" /> : <Play className="size-4" />} {playing ? "Pause" : "Play"}
              </button>
              <div className="mx-1 h-6 w-px bg-line" />
              <button onClick={splitHere} disabled={head <= 0.01 || head >= 0.99} title="Cut the recording in two where the playhead is" className="flex h-10 items-center gap-2 rounded-lg bg-surface-4 px-3 text-[14px] font-semibold text-ink hover:bg-surface-5 disabled:opacity-40"><SplitSquareHorizontal className="size-4" /> Split here</button>
              <button onClick={crop} disabled={!sel} title="Keep only the selected part" className="flex h-10 items-center gap-2 rounded-lg bg-surface-4 px-3 text-[14px] font-semibold text-ink hover:bg-surface-5 disabled:opacity-40"><Scissors className="size-4" /> Crop to selection</button>
              <button onClick={saveSelection} disabled={!sel || savingSel} title="Save just the selected part to a file" className="flex h-10 items-center gap-2 rounded-lg bg-surface-4 px-3 text-[14px] font-semibold text-ink hover:bg-surface-5 disabled:opacity-40">{savingSel ? <Loader2 className="size-4 animate-spin" /> : <Save className="size-4" />} Save selection…</button>
              <div className="mx-1 h-6 w-px bg-line" />
              <button onClick={() => fade("in")} className="flex h-10 items-center gap-2 rounded-lg bg-surface-4 px-3 text-[14px] font-semibold text-ink hover:bg-surface-5"><TrendingUp className="size-4" /> Fade in</button>
              <button onClick={() => fade("out")} className="flex h-10 items-center gap-2 rounded-lg bg-surface-4 px-3 text-[14px] font-semibold text-ink hover:bg-surface-5"><TrendingDown className="size-4" /> Fade out</button>
              <button onClick={normalize} className="flex h-10 items-center gap-2 rounded-lg bg-surface-4 px-3 text-[14px] font-semibold text-ink hover:bg-surface-5"><Maximize2 className="size-4" /> Even out volume</button>
              <button onClick={reset} disabled={!dirty} className="flex h-10 items-center gap-2 rounded-lg px-3 text-[14px] font-medium text-ink-muted hover:bg-surface-4 disabled:opacity-40"><RotateCcw className="size-4" /> Reset</button>
            </div>

            <div className="mt-5 flex items-center justify-end gap-2 border-t border-line pt-4">
              <button onClick={() => { stopPlayback(); onClose(); }} className="h-10 rounded-lg px-4 text-[14px] font-medium text-ink-muted hover:bg-surface-4">Cancel</button>
              <button onClick={() => exportAs("mp3")} disabled={busy !== null} className="flex h-10 items-center gap-2 rounded-lg bg-surface-4 px-4 text-[14px] font-bold text-ink hover:bg-surface-5 disabled:opacity-60">{busy === "mp3" ? <Loader2 className="size-4 animate-spin" /> : null} Save MP3</button>
              <button onClick={apply} className="flex h-10 items-center gap-2 rounded-lg bg-primary px-5 text-[14px] font-bold text-white hover:bg-primary-bright"><Check className="size-4" /> Apply</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
