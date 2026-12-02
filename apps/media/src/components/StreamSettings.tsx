import { useState, type ReactNode } from "react";
import { Radio, Copy, Check, Palette, TvMinimal } from "lucide-react";
import { useStreamStore, type OverlayStyle } from "../stores/stream-store";

function Card({ title, icon, children }: { title: string; icon?: ReactNode; children: ReactNode }) {
  return (
    <section className="rounded-xl border border-line bg-surface-2 p-4 shadow-sm">
      <h3 className="mb-3 flex items-center gap-2 text-[16px] font-semibold text-ink">{icon}{title}</h3>
      {children}
    </section>
  );
}

function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="mt-3 flex cursor-pointer items-center gap-2.5 text-[14px] text-ink">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="size-4 accent-[var(--color-primary)]" />
      {label}
    </label>
  );
}

const POSITIONS: { id: OverlayStyle["position"]; label: string }[] = [
  { id: "top", label: "Top" }, { id: "middle", label: "Middle" }, { id: "bottom", label: "Bottom" },
];
const SIZES: { id: OverlayStyle["size"]; label: string }[] = [
  { id: "s", label: "Small" }, { id: "m", label: "Medium" }, { id: "l", label: "Large" }, { id: "xl", label: "Extra large" },
];

function Seg<T extends string>({ value, options, onChange }: { value: T; options: { id: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <div className="inline-flex overflow-hidden rounded-lg border border-line-bright">
      {options.map((o) => (
        <button key={o.id} onClick={() => onChange(o.id)} className={`px-3 py-1.5 text-[13px] font-medium ${value === o.id ? "bg-primary text-white" : "bg-surface-2 text-ink-muted hover:bg-surface-4"}`}>{o.label}</button>
      ))}
    </div>
  );
}

export function StreamSettings() {
  const { started, port, style, setStyle, start } = useStreamStore();
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const url = port ? `http://localhost:${port}/` : "";

  async function turnOn() {
    setBusy(true);
    await start();
    setBusy(false);
  }
  function copy() {
    navigator.clipboard?.writeText(url).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }).catch(() => {});
  }

  return (
    <div className="h-full overflow-y-auto p-3">
      <div className="mx-auto grid max-w-4xl gap-3">
        <Card title="Livestream words on a see-through background" icon={<Radio className="size-5 text-primary-bright" />}>
          <p className="mb-3 text-[14px] text-ink-muted">
            WorshipHQ can send the live words to OBS or vMix with a <b className="text-ink">transparent background</b>, so the verse or lyric sits straight over your camera &mdash; no green screen needed. Turn it on, then add the address below as a <b className="text-ink">Browser Source</b> (OBS) or <b className="text-ink">Web Browser input</b> (vMix). It updates by itself every time you change a slide.
          </p>

          {!started ? (
            <button onClick={turnOn} disabled={busy} className="flex h-11 items-center gap-2 rounded-lg bg-primary px-5 text-[15px] font-bold text-white hover:bg-primary-bright disabled:opacity-60">
              <Radio className="size-5" /> {busy ? "Turning on…" : "Turn on the livestream overlay"}
            </button>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <code className="flex-1 select-all rounded-lg border border-line-bright bg-surface-1 px-3 py-2.5 text-[15px] font-semibold text-ink">{url}</code>
                <button onClick={copy} className="flex h-11 items-center gap-2 rounded-lg bg-surface-4 px-4 text-[14px] font-semibold text-ink hover:bg-surface-5">
                  {copied ? <><Check className="size-4 text-success" /> Copied</> : <><Copy className="size-4" /> Copy</>}
                </button>
              </div>
              <p className="mt-2 text-[13px] text-ink-muted">In OBS: <b className="text-ink">+ &rsaquo; Browser</b>, paste this, set it to 1920 &times; 1080. It is already see-through. (On a separate streaming computer, use this computer&rsquo;s IP address in place of <i>localhost</i>.)</p>

              <div className="mt-3 overflow-hidden rounded-lg border border-line" style={{ background: "linear-gradient(135deg,#1f2937,#334155 60%,#0f172a)" }}>
                <div className="relative" style={{ aspectRatio: "16 / 9" }}>
                  <iframe title="Overlay preview" src={url} className="absolute inset-0 size-full" style={{ border: 0, background: "transparent" }} />
                  <span className="absolute left-2 top-2 rounded bg-black/40 px-2 py-0.5 text-[11px] text-white/80">Preview &mdash; your camera shows through the clear areas</span>
                </div>
              </div>
            </>
          )}
        </Card>

        <Card title="How the words look on the stream" icon={<Palette className="size-5 text-primary-bright" />}>
          <div className="grid gap-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[14px] text-ink">Position</span>
              <Seg value={style.position} options={POSITIONS} onChange={(v) => setStyle({ position: v })} />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[14px] text-ink">Text size</span>
              <Seg value={style.size} options={SIZES} onChange={(v) => setStyle({ size: v })} />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[14px] text-ink">Words colour</span>
              <div className="flex items-center gap-2">
                <input type="color" value={style.color} onChange={(e) => setStyle({ color: e.target.value })} className="h-9 w-14 cursor-pointer rounded border border-line-bright bg-surface-2" />
                <button onClick={() => setStyle({ color: "#ffffff" })} className="rounded-lg px-3 py-1.5 text-[13px] text-ink-muted hover:bg-surface-4">White</button>
                <button onClick={() => setStyle({ color: "#ffd76a" })} className="rounded-lg px-3 py-1.5 text-[13px] text-ink-muted hover:bg-surface-4">Gold</button>
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[14px] text-ink">Width</span>
              <input type="range" min={50} max={100} value={style.width} onChange={(e) => setStyle({ width: Number(e.target.value) })} className="w-48 accent-[var(--color-primary)]" />
            </div>
            <div className="grid gap-0 sm:grid-cols-2">
              <Toggle label="Show the scripture reference" checked={style.showRef} onChange={(v) => setStyle({ showRef: v })} />
              <Toggle label="Show the second Bible version" checked={style.showSecond} onChange={(v) => setStyle({ showSecond: v })} />
              <Toggle label="Translucent bar behind the words" checked={style.bar} onChange={(v) => setStyle({ bar: v })} />
              <Toggle label="UPPERCASE the words" checked={style.uppercase} onChange={(v) => setStyle({ uppercase: v })} />
            </div>
          </div>
        </Card>

        <Card title="Rather use a green screen?" icon={<TvMinimal className="size-5 text-primary-bright" />}>
          <p className="text-[14px] text-ink-muted">If your software can&rsquo;t take a browser source, open <b className="text-ink">Livestream words window (OBS)</b> from the Live menu instead &mdash; it shows the words on plain green for a Window Capture + Color Key. The see-through overlay above is cleaner where it works.</p>
        </Card>
      </div>
    </div>
  );
}
