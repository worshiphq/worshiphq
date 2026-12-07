import { create } from "zustand";
import { mediaUrl, isDesktopApp } from "../lib/media-src";

/**
 * Records sound from a microphone (or the sound desk feed) to a .wav file the church can keep.
 * The capture lives here, not in the page, so recording carries on while the operator moves
 * around the app (Bible, Songs…) during the sermon. One recording at a time.
 *
 * In the desktop app the audio is streamed straight to a file on disk a second or two at a time,
 * so nothing is ever held whole in memory and a recording can't be lost if the app or computer
 * stops unexpectedly — a half-finished file is finalised and recovered on the next launch.
 */
export interface Recording {
  id: string;
  name: string;
  /** In the browser only: the finished WAV in memory. On the desktop the file on disk is the source. */
  blob?: Blob;
  url: string;     // for playing it back here (a file URL on the desktop, an object URL in the browser)
  path?: string;   // the .wav on disk (desktop) — the safety net
  seconds: number;
  bytes: number;
  at: number;      // when it was made (epoch ms)
  saved?: string;  // the file it was exported to, once the operator saves a copy
  recovered?: boolean; // it was rescued from a previous unexpected shutdown
}

type Status = "idle" | "recording" | "paused";

/** Formats a recording can be saved as. WAV is lossless; MP3 is ~10× smaller for sharing/email. */
export type ExportFormat = "wav" | "mp3";

/** Recordings longer than this can't be loaded whole into memory to edit or make an MP3 (~1.2 GB WAV ≈ 3.5 h). */
const IN_MEMORY_LIMIT = 1_200_000_000;

interface RecorderState {
  status: Status;
  seconds: number;        // length of the recording in progress
  level: number;          // 0–100, how loud the sound is right now
  deviceId: string;       // "default" or a microphone's id
  micName: string;        // the microphone actually in use
  error: string | null;
  recordings: Recording[];
  setDevice: (id: string) => void;
  start: () => Promise<void>;
  pause: () => void;
  resume: () => void;
  stop: () => Promise<void>;  // finishes the recording and keeps it in the list
  discard: () => void;        // throws the recording in progress away
  remove: (id: string) => void;
  rename: (id: string, name: string) => void;
  save: (id: string) => Promise<boolean>;                         // saves as WAV (kept for callers)
  saveAs: (id: string, format: ExportFormat) => Promise<boolean>; // saves as WAV or MP3
  decode: (id: string) => Promise<{ data: Float32Array; rate: number } | null>; // PCM for the editor
  replace: (id: string, samples: Float32Array, rate: number) => Promise<void>;  // swap in an edited version
  /** Add a brand-new recording from samples (the editor's Split makes the second part this way). */
  addRecording: (samples: Float32Array, rate: number, name: string) => Promise<void>;
  /** Save a chosen region of samples to a file the operator picks, without changing any recording. */
  exportSelection: (samples: Float32Array, rate: number, name: string) => Promise<boolean>;
  /** Rescue any recording left unfinished by a previous crash. Call once at startup. */
  recoverCrashed: () => Promise<void>;
}

// Module-level capture, so it survives page changes and React re-renders.
let ctx: AudioContext | null = null;
let stream: MediaStream | null = null;
let node: ScriptProcessorNode | null = null;
let source: MediaStreamAudioSourceNode | null = null;
let chunks: Float32Array[] = []; // browser fallback: the whole recording in memory
let captured = 0;         // samples collected so far
let rate = 48000;         // the microphone's sample rate
let paused = false;
let lastShown = 0;        // throttles how often the timer/level update the UI

// Desktop streaming-to-disk buffers.
let toDisk = false;       // this recording is being written to disk as it goes
let pend: Int16Array[] = [];  // samples captured but not yet flushed to disk
let pendLen = 0;          // samples in `pend`
let flushing = false;     // a flush is in flight (don't start another)
let writeError = false;   // a disk write failed

const invoke = async (cmd: string, args?: Record<string, unknown>) => {
  const { invoke: inv } = await import("@tauri-apps/api/core");
  return inv(cmd, args);
};

/** Mono float samples (-1..1) → 16-bit little-endian PCM. */
function toInt16(f: Float32Array): Int16Array {
  const out = new Int16Array(f.length);
  for (let i = 0; i < f.length; i++) {
    const x = Math.max(-1, Math.min(1, f[i]));
    out[i] = x < 0 ? x * 0x8000 : x * 0x7fff;
  }
  return out;
}

/** Send the samples gathered so far to the file on disk. Batches ~1s at a time to keep IPC light. */
async function flushToDisk(force = false): Promise<void> {
  if (!toDisk || flushing) return;
  if (pendLen === 0) return;
  if (!force && pendLen < rate) return;
  const batch = pend;
  const n = pendLen;
  pend = [];
  pendLen = 0;
  flushing = true;
  try {
    const merged = new Int16Array(n);
    let o = 0;
    for (const b of batch) { merged.set(b, o); o += b.length; }
    const bytes = new Uint8Array(merged.buffer, 0, merged.byteLength);
    const { invoke: inv } = await import("@tauri-apps/api/core");
    await inv("recorder_write", bytes as unknown as Record<string, unknown>);
  } catch {
    writeError = true;
  } finally {
    flushing = false;
  }
}

/** 16-bit PCM WAV from mono float samples. Plays in any media player and imports into any software. */
function wav(samples: Float32Array, sampleRate: number): Uint8Array {
  const buf = new ArrayBuffer(44 + samples.length * 2);
  const v = new DataView(buf);
  const w = (o: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, "RIFF"); v.setUint32(4, 36 + samples.length * 2, true); w(8, "WAVE");
  w(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  w(36, "data"); v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const x = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(44 + i * 2, x < 0 ? x * 0x8000 : x * 0x7fff, true);
  }
  return new Uint8Array(buf);
}

/** Read the 16-bit PCM samples and sample rate back out of one of our own mono WAV blobs. */
async function pcmFromWav(blob: Blob): Promise<{ samples: Int16Array; rate: number }> {
  const buf = new DataView(await blob.arrayBuffer());
  const sampleRate = buf.getUint32(24, true) || rate;
  // Find the "data" chunk rather than trusting a fixed 44-byte header.
  let off = 12;
  let dataOff = 44, dataLen = buf.byteLength - 44;
  while (off + 8 <= buf.byteLength) {
    const id = String.fromCharCode(buf.getUint8(off), buf.getUint8(off + 1), buf.getUint8(off + 2), buf.getUint8(off + 3));
    const len = buf.getUint32(off + 4, true);
    if (id === "data") { dataOff = off + 8; dataLen = len; break; }
    off += 8 + len + (len & 1);
  }
  const n = Math.floor(Math.min(dataLen, buf.byteLength - dataOff) / 2);
  const samples = new Int16Array(n);
  for (let i = 0; i < n; i++) samples[i] = buf.getInt16(dataOff + i * 2, true);
  return { samples, rate: sampleRate };
}

/** Read a WAV blob back into float samples (-1..1) for editing. */
async function decodeFloat(blob: Blob): Promise<{ data: Float32Array; rate: number }> {
  const { samples, rate: sr } = await pcmFromWav(blob);
  const data = new Float32Array(samples.length);
  for (let i = 0; i < samples.length; i++) data[i] = samples[i] / 0x8000;
  return { data, rate: sr };
}

/** Encode mono 16-bit PCM to MP3 (128 kbps). lamejs is loaded only when the operator actually exports MP3. */
async function encodeMp3(samples: Int16Array, sampleRate: number): Promise<Uint8Array> {
  const { Mp3Encoder } = await import("@breezystack/lamejs");
  const enc = new Mp3Encoder(1, sampleRate, 128);
  const block = 1152;
  const parts: Uint8Array[] = [];
  for (let i = 0; i < samples.length; i += block) {
    const out = enc.encodeBuffer(samples.subarray(i, i + block));
    if (out.length) parts.push(new Uint8Array(out));
  }
  const end = enc.flush();
  if (end.length) parts.push(new Uint8Array(end));
  const total = parts.reduce((s, p) => s + p.length, 0);
  const mp3 = new Uint8Array(total);
  let o = 0;
  for (const p of parts) { mp3.set(p, o); o += p.length; }
  return mp3;
}

/** Write bytes to a path the operator chooses, via the Rust save_bytes_file command. */
async function writeFile(path: string, bytes: Uint8Array): Promise<void> {
  const enc = btoa(unescape(encodeURIComponent(path))).replace(/\+/g, "-").replace(/\//g, "_");
  const { invoke: inv } = await import("@tauri-apps/api/core");
  await inv("save_bytes_file", bytes as unknown as Record<string, unknown>, { headers: { "x-path": enc } });
}

function teardown() {
  try { node?.disconnect(); } catch { /* ignore */ }
  try { source?.disconnect(); } catch { /* ignore */ }
  try { stream?.getTracks().forEach((t) => t.stop()); } catch { /* ignore */ }
  try { ctx?.close(); } catch { /* ignore */ }
  node = null; source = null; stream = null; ctx = null;
  chunks = []; captured = 0; paused = false;
  pend = []; pendLen = 0; flushing = false;
}

function friendlyName(at: number): string {
  const d = new Date(at);
  const two = (n: number) => String(n).padStart(2, "0");
  return `Recording ${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}.${two(d.getMinutes())}`;
}

export const useRecorderStore = create<RecorderState>((set, get) => ({
  status: "idle",
  seconds: 0,
  level: 0,
  deviceId: (() => { try { return localStorage.getItem("whq-recorder-device") || "default"; } catch { return "default"; } })(),
  micName: "",
  error: null,
  recordings: [],

  setDevice: (id) => { try { localStorage.setItem("whq-recorder-device", id); } catch { /* ignore */ } set({ deviceId: id }); },

  start: async () => {
    if (get().status !== "idle") return;
    set({ error: null });
    const chosen = get().deviceId;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          deviceId: chosen && chosen !== "default" ? { exact: chosen } : undefined,
          channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false,
        },
      });
    } catch (e) {
      const name = (e as DOMException)?.name;
      set({ error: name === "NotAllowedError"
        ? "Windows isn't letting WorshipHQ use the microphone. Open Settings › Privacy › Microphone in Windows and turn on access for apps."
        : "Couldn't open the microphone. Check it is plugged in, and that no other program is using it." });
      teardown();
      return;
    }
    ctx = new AudioContext();
    rate = ctx.sampleRate;
    source = ctx.createMediaStreamSource(stream);
    node = ctx.createScriptProcessor(4096, 1, 1);
    chunks = []; captured = 0; paused = false; lastShown = 0;
    pend = []; pendLen = 0; flushing = false; writeError = false;

    // In the desktop app, open a file on disk and stream straight to it. If that fails, fall back to memory.
    toDisk = false;
    if (isDesktopApp()) {
      try {
        await invoke("recorder_start", { sampleRate: Math.round(rate) });
        toDisk = true;
      } catch {
        toDisk = false;
      }
    }

    node.onaudioprocess = (ev) => {
      const input = ev.inputBuffer.getChannelData(0);
      let peak = 0;
      for (let i = 0; i < input.length; i++) { const a = Math.abs(input[i]); if (a > peak) peak = a; }
      if (!paused) {
        captured += input.length;
        if (toDisk) {
          pend.push(toInt16(input));
          pendLen += input.length;
          void flushToDisk();
        } else {
          chunks.push(new Float32Array(input));
        }
      }
      const now = performance.now();
      if (now - lastShown > 100) {
        lastShown = now;
        set({ seconds: captured / rate, level: paused ? 0 : Math.min(100, Math.round(peak * 140)) });
      }
    };
    source.connect(node);
    node.connect(ctx.destination); // keeps onaudioprocess firing; the node writes no output, so nothing is played back
    set({ status: "recording", seconds: 0, level: 0, micName: stream.getAudioTracks()[0]?.label || "Microphone" });
  },

  pause: () => { if (get().status !== "recording") return; paused = true; set({ status: "paused", level: 0 }); },
  resume: () => { if (get().status !== "paused") return; paused = false; set({ status: "recording" }); },

  stop: async () => {
    if (get().status === "idle") return;
    const wasToDisk = toDisk;
    const seconds = captured / rate;
    const sr = rate;

    if (wasToDisk) {
      paused = true; // stop gathering new audio while we finish
      await flushToDisk(true);
      // Let any in-flight flush finish, then flush whatever arrived during it.
      let guard = 0;
      while (flushing && guard++ < 300) { await new Promise((r) => setTimeout(r, 10)); }
      await flushToDisk(true);
      teardown();
      set({ status: "idle", seconds: 0, level: 0, micName: "" });
      if (seconds < 0.3) { try { await invoke("recorder_cancel"); } catch { /* ignore */ } return; }
      try {
        const fin = await invoke("recorder_finish") as { path: string; seconds: number; bytes: number };
        const at = Date.now();
        const rec: Recording = {
          id: crypto.randomUUID(), name: friendlyName(at),
          url: mediaUrl(fin.path), path: fin.path,
          seconds: fin.seconds || seconds, bytes: fin.bytes, at,
        };
        set((s) => ({ recordings: [rec, ...s.recordings] }));
        if (writeError) set({ error: "Some of the recording couldn't be written to disk, so a little may be missing." });
      } catch (e) {
        set({ error: `The recording couldn't be finished: ${e}` });
      }
      return;
    }

    // Browser fallback: build the WAV from memory.
    const all = new Float32Array(captured);
    let o = 0;
    for (const c of chunks) { all.set(c, o); o += c.length; }
    teardown();
    set({ status: "idle", seconds: 0, level: 0, micName: "" });
    if (seconds < 0.3) return; // a tap, not a recording
    const bytes = wav(all, sr);
    const blob = new Blob([bytes.buffer as ArrayBuffer], { type: "audio/wav" });
    const at = Date.now();
    const rec: Recording = { id: crypto.randomUUID(), name: friendlyName(at), blob, url: URL.createObjectURL(blob), seconds, bytes: blob.size, at };
    set((s) => ({ recordings: [rec, ...s.recordings] }));
  },

  discard: () => {
    if (get().status === "idle") return;
    const wasToDisk = toDisk;
    teardown();
    set({ status: "idle", seconds: 0, level: 0, micName: "" });
    if (wasToDisk) invoke("recorder_cancel").catch(() => {});
  },

  remove: (id) => {
    const r = get().recordings.find((x) => x.id === id);
    if (r) {
      if (r.path) invoke("recorder_delete", { path: r.path }).catch(() => {});
      else try { URL.revokeObjectURL(r.url); } catch { /* ignore */ }
    }
    set((s) => ({ recordings: s.recordings.filter((x) => x.id !== id) }));
  },

  rename: (id, name) => set((s) => ({ recordings: s.recordings.map((r) => (r.id === id ? { ...r, name } : r)) })),

  save: (id) => get().saveAs(id, "wav"),

  saveAs: async (id, format) => {
    const rec = get().recordings.find((r) => r.id === id);
    if (!rec) return false;
    const safe = rec.name.replace(/[\\/:*?"<>|]+/g, " ").trim() || "Recording";
    try {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const label = format === "mp3" ? "MP3 audio" : "WAV audio";
      const path = await save({ title: "Save the recording", defaultPath: `${safe}.${format}`, filters: [{ name: label, extensions: [format] }] });
      if (!path) return false;

      if (rec.path) {
        if (format === "wav") {
          await invoke("recorder_copy", { from: rec.path, to: path });
        } else {
          if (rec.bytes > IN_MEMORY_LIMIT) {
            set({ error: "This recording is too long to turn into an MP3 here. Save it as WAV instead." });
            return false;
          }
          const raw = await invoke("recorder_read", { path: rec.path }) as number[];
          const { samples, rate: sr } = await pcmFromWav(new Blob([Uint8Array.from(raw)]));
          await writeFile(path, await encodeMp3(samples, sr));
        }
      } else if (rec.blob) {
        let bytes: Uint8Array;
        if (format === "mp3") {
          const { samples, rate: sr } = await pcmFromWav(rec.blob);
          bytes = await encodeMp3(samples, sr);
        } else {
          bytes = new Uint8Array(await rec.blob.arrayBuffer());
        }
        await writeFile(path, bytes);
      } else {
        return false;
      }
      set((s) => ({ recordings: s.recordings.map((r) => (r.id === id ? { ...r, saved: path } : r)) }));
      return true;
    } catch {
      return false;
    }
  },

  decode: async (id) => {
    const rec = get().recordings.find((r) => r.id === id);
    if (!rec) return null;
    try {
      if (rec.path) {
        if (rec.bytes > IN_MEMORY_LIMIT) return null; // too long to load whole for editing
        const raw = await invoke("recorder_read", { path: rec.path }) as number[];
        return await decodeFloat(new Blob([Uint8Array.from(raw)]));
      }
      if (rec.blob) return await decodeFloat(rec.blob);
      return null;
    } catch { return null; }
  },

  replace: async (id, samples, sr) => {
    const bytes = wav(samples, sr);
    const rec = get().recordings.find((r) => r.id === id);
    if (rec?.path) {
      try { await writeFile(rec.path, bytes); } catch { /* ignore */ }
      set((s) => ({
        recordings: s.recordings.map((r) => (r.id === id
          ? { ...r, url: `${mediaUrl(r.path!)}?v=${Date.now()}`, seconds: samples.length / sr, bytes: bytes.length, saved: undefined }
          : r)),
      }));
    } else {
      const blob = new Blob([bytes.buffer as ArrayBuffer], { type: "audio/wav" });
      set((s) => ({
        recordings: s.recordings.map((r) => {
          if (r.id !== id) return r;
          try { URL.revokeObjectURL(r.url); } catch { /* ignore */ }
          return { ...r, blob, url: URL.createObjectURL(blob), seconds: samples.length / sr, bytes: blob.size, saved: undefined };
        }),
      }));
    }
  },

  addRecording: async (samples, sr, name) => {
    const bytes = wav(samples, sr);
    if (isDesktopApp()) {
      try {
        const path = await invoke("recorder_save", bytes as unknown as Record<string, unknown>) as string;
        const at = Date.now();
        const rec: Recording = { id: crypto.randomUUID(), name, url: mediaUrl(path), path, seconds: samples.length / sr, bytes: bytes.length, at };
        set((s) => ({ recordings: [rec, ...s.recordings] }));
        return;
      } catch { /* fall back to an in-memory blob */ }
    }
    const blob = new Blob([bytes.buffer as ArrayBuffer], { type: "audio/wav" });
    const at = Date.now();
    const rec: Recording = { id: crypto.randomUUID(), name, blob, url: URL.createObjectURL(blob), seconds: samples.length / sr, bytes: blob.size, at };
    set((s) => ({ recordings: [rec, ...s.recordings] }));
  },

  exportSelection: async (samples, sr, name) => {
    if (samples.length < 2) return false;
    const safe = name.replace(/[\\/:*?"<>|]+/g, " ").trim() || "Selection";
    try {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const path = await save({
        title: "Save the selection",
        defaultPath: `${safe}.wav`,
        filters: [{ name: "WAV audio", extensions: ["wav"] }, { name: "MP3 audio", extensions: ["mp3"] }],
      });
      if (!path) return false;
      if (/\.mp3$/i.test(path)) {
        if (samples.length * 2 > IN_MEMORY_LIMIT) return false;
        await writeFile(path, await encodeMp3(toInt16(samples), sr));
      } else {
        await writeFile(path, wav(samples, sr));
      }
      return true;
    } catch { return false; }
  },

  recoverCrashed: async () => {
    if (!isDesktopApp()) return;
    try {
      const found = await invoke("recorder_recover") as { path: string; seconds: number; bytes: number; recovered: boolean }[];
      if (!found?.length) return;
      const at = Date.now();
      const recs: Recording[] = found.map((f) => ({
        id: crypto.randomUUID(),
        name: f.path.replace(/^.*[\\/]/, "").replace(/\.wav$/i, "") || friendlyName(at),
        url: mediaUrl(f.path),
        path: f.path,
        seconds: f.seconds,
        bytes: f.bytes,
        at,
        recovered: true,
      }));
      set((s) => ({ recordings: [...recs, ...s.recordings] }));
    } catch { /* ignore */ }
  },
}));

export function formatClock(s: number): string {
  if (!isFinite(s) || s < 0) s = 0;
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = Math.floor(s % 60);
  const two = (n: number) => String(n).padStart(2, "0");
  return h ? `${h}:${two(m)}:${two(sec)}` : `${m}:${two(sec)}`;
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}
