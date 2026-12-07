import { useEffect, useRef, useState } from "react";
import { AudioLines, Circle, Pause, Play, Square, Download, Trash2, Check, Pencil, ChevronDown, Loader2, SlidersHorizontal } from "lucide-react";
import { useRecorderStore, formatClock, formatBytes, type ExportFormat } from "../stores/recorder-store";
import { RecorderEditor } from "./RecorderEditor";

export function RecorderView() {
  const r = useRecorderStore();
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [editId, setEditId] = useState<string | null>(null);
  const recording = r.status === "recording";
  const paused = r.status === "paused";
  const live = recording || paused;

  async function loadDevices() {
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      setDevices(list.filter((d) => d.kind === "audioinput"));
    } catch { /* not allowed yet */ }
  }
  useEffect(() => { loadDevices(); }, []);
  // Microphone names only appear once recording has been allowed once.
  useEffect(() => { if (live) loadDevices(); }, [live]);

  return (
    <div className="h-full overflow-y-auto p-3">
      <div className="mx-auto grid max-w-4xl gap-3">

        {/* ─── Recorder ─── */}
        <section className="rounded-xl border border-line bg-surface-2 p-5 shadow-sm">
          <div className="flex items-center gap-4">
            <div className={`grid size-16 place-items-center rounded-2xl ${recording ? "bg-danger text-white" : paused ? "bg-gold text-white" : "bg-surface-4 text-ink-muted"}`}>
              <AudioLines className="size-8" />
            </div>
            <div className="min-w-0 flex-1">
              <h1 className="text-[20px] font-bold text-ink">Sound recorder</h1>
              <p className="text-[14px] text-ink-muted">
                {recording ? `Recording${r.micName ? ` from ${r.micName}` : ""}…`
                  : paused ? "Paused — press Resume to carry on."
                  : "Record the sermon or any sound to a file you can keep. It keeps recording while you move around the app."}
              </p>
            </div>
            <div className="text-right">
              <div className={`font-mono text-[28px] font-bold tabular-nums ${recording ? "text-danger" : paused ? "text-gold" : "text-ink-faint"}`}>
                {formatClock(r.seconds)}
              </div>
            </div>
          </div>

          {/* Level meter */}
          <div className="mt-4 h-3 overflow-hidden rounded-full bg-surface-4">
            <div
              className={`h-full rounded-full transition-[width] duration-75 ${r.level > 85 ? "bg-danger" : r.level > 60 ? "bg-gold" : "bg-success"}`}
              style={{ width: `${live ? r.level : 0}%` }}
            />
          </div>

          {/* Controls */}
          <div className="mt-4 flex flex-wrap items-center gap-2">
            {!live && (
              <button
                onClick={() => r.start()}
                className="flex h-11 items-center gap-2 rounded-lg bg-danger px-5 text-[15px] font-bold text-white hover:brightness-110"
              >
                <Circle className="size-4 fill-white" /> Start recording
              </button>
            )}
            {recording && (
              <button onClick={() => r.pause()} className="flex h-11 items-center gap-2 rounded-lg bg-surface-4 px-5 text-[15px] font-semibold text-ink hover:bg-surface-5">
                <Pause className="size-5" /> Pause
              </button>
            )}
            {paused && (
              <button onClick={() => r.resume()} className="flex h-11 items-center gap-2 rounded-lg bg-primary px-5 text-[15px] font-bold text-white hover:bg-primary-bright">
                <Play className="size-5" /> Resume
              </button>
            )}
            {live && (
              <>
                <button onClick={() => r.stop()} className="flex h-11 items-center gap-2 rounded-lg bg-ink px-5 text-[15px] font-bold text-white hover:brightness-125">
                  <Square className="size-4 fill-white" /> Stop &amp; keep
                </button>
                <button onClick={() => { if (confirm("Throw this recording away?")) r.discard(); }} className="h-11 rounded-lg px-4 text-[15px] font-medium text-ink-muted hover:bg-surface-4 hover:text-danger">
                  Discard
                </button>
              </>
            )}

            {!live && (
              <select
                value={r.deviceId}
                onChange={(e) => r.setDevice(e.target.value)}
                className="ml-auto h-11 min-w-[220px] rounded-lg border border-line-bright bg-surface-2 px-2 text-[14px] text-ink"
                title="Which microphone to record from"
              >
                <option value="default">Windows default microphone</option>
                {devices.filter((d) => d.deviceId !== "default" && d.deviceId !== "communications").map((d, i) => (
                  <option key={d.deviceId} value={d.deviceId}>{d.label || `Microphone ${i + 1}`}</option>
                ))}
              </select>
            )}
          </div>

          {r.error && <p className="mt-3 rounded-lg bg-danger/10 p-2.5 text-[13px] text-danger">{r.error}</p>}
        </section>

        {/* ─── Recordings ─── */}
        {r.recordings.length > 0 && (
          <section className="rounded-xl border border-line bg-surface-2 p-4 shadow-sm">
            <h2 className="mb-2 px-1 text-[13px] font-semibold uppercase tracking-wide text-ink-faint">This session's recordings</h2>
            <div className="grid gap-2">
              {r.recordings.map((rec) => <RecordingRow key={rec.id} id={rec.id} onEdit={() => setEditId(rec.id)} />)}
            </div>
            <p className="mt-2 px-1 text-[12px] text-ink-faint">Recordings are written to this computer as you record, so they're safe even if the app closes. Use Save to keep a copy wherever you like.</p>
          </section>
        )}
      </div>

      {editId && <RecorderEditor id={editId} onClose={() => setEditId(null)} />}
    </div>
  );
}

function RecordingRow({ id, onEdit }: { id: string; onEdit: () => void }) {
  const rec = useRecorderStore((s) => s.recordings.find((x) => x.id === id));
  const { saveAs, remove, rename } = useRecorderStore();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(rec?.name ?? "");
  const [saving, setSaving] = useState<ExportFormat | null>(null);
  const [menu, setMenu] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menu) return;
    const onDown = (e: MouseEvent) => { if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenu(false); };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [menu]);

  if (!rec) return null;

  async function run(format: ExportFormat) {
    setMenu(false);
    setSaving(format);
    try { await saveAs(id, format); } finally { setSaving(null); }
  }

  return (
    <div className="flex flex-wrap items-center gap-3 rounded-lg border border-line bg-surface-1 p-3">
      <div className="min-w-0 flex-1">
        {editing ? (
          <input
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            onBlur={() => { rename(id, name.trim() || rec.name); setEditing(false); }}
            onKeyDown={(e) => { if (e.key === "Enter") { rename(id, name.trim() || rec.name); setEditing(false); } if (e.key === "Escape") { setName(rec.name); setEditing(false); } }}
            className="w-full rounded border border-line-bright bg-surface-2 px-2 py-1 text-[14px] font-semibold text-ink"
          />
        ) : (
          <button onClick={() => { setName(rec.name); setEditing(true); }} className="group flex items-center gap-1.5 text-left text-[14px] font-semibold text-ink">
            <span className="truncate">{rec.name}</span>
            <Pencil className="size-3.5 shrink-0 text-ink-faint opacity-0 group-hover:opacity-100" />
          </button>
        )}
        <div className="mt-0.5 text-[12px] text-ink-faint">
          {formatClock(rec.seconds)} · {formatBytes(rec.bytes)} · WAV
          {rec.recovered && <span className="ml-1 font-semibold text-gold">· recovered</span>}
          {rec.saved && <span className="ml-1 text-success">· saved a copy</span>}
        </div>
      </div>
      <audio controls src={rec.url} className="h-9 w-[220px] max-w-full" />
      <div className="flex items-center gap-1">
        <button
          onClick={onEdit}
          className="flex h-9 items-center gap-1.5 rounded-lg bg-surface-4 px-3 text-[13px] font-semibold text-ink hover:bg-surface-5"
          title="Trim, fade and clean up this recording"
        >
          <SlidersHorizontal className="size-4" /> Edit
        </button>
        <div ref={menuRef} className="relative">
          <button
            onClick={() => setMenu((m) => !m)}
            disabled={saving !== null}
            className="flex h-9 items-center gap-1.5 rounded-lg bg-primary px-3 text-[13px] font-bold text-white hover:bg-primary-bright disabled:opacity-60"
            title="Save this recording to a file"
          >
            {saving ? <Loader2 className="size-4 animate-spin" /> : rec.saved ? <Check className="size-4" /> : <Download className="size-4" />}
            {saving === "mp3" ? "Encoding…" : saving === "wav" ? "Saving…" : rec.saved ? "Save again" : "Save"}
            {saving === null && <ChevronDown className="size-3.5 opacity-80" />}
          </button>
          {menu && (
            <div className="absolute right-0 z-10 mt-1 w-56 overflow-hidden rounded-lg border border-line-bright bg-surface-2 shadow-lg">
              <button onClick={() => run("wav")} className="flex w-full items-start gap-2 px-3 py-2 text-left hover:bg-surface-4">
                <Download className="mt-0.5 size-4 shrink-0 text-ink-muted" />
                <span><span className="block text-[13px] font-semibold text-ink">WAV</span><span className="block text-[11px] text-ink-faint">Full quality · larger file</span></span>
              </button>
              <button onClick={() => run("mp3")} className="flex w-full items-start gap-2 border-t border-line px-3 py-2 text-left hover:bg-surface-4">
                <Download className="mt-0.5 size-4 shrink-0 text-ink-muted" />
                <span><span className="block text-[13px] font-semibold text-ink">MP3</span><span className="block text-[11px] text-ink-faint">~10× smaller · good for sharing &amp; email</span></span>
              </button>
            </div>
          )}
        </div>
        <button
          onClick={() => { if (confirm("Delete this recording?")) remove(id); }}
          className="grid size-9 place-items-center rounded-lg text-ink-muted hover:bg-surface-4 hover:text-danger"
          title="Delete"
        >
          <Trash2 className="size-4" />
        </button>
      </div>
    </div>
  );
}
