"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ArrowDown, ArrowUp, Loader2, Trash2, Upload } from "lucide-react";
import type { LiveAd } from "@/lib/live-ad";
import { addLiveAdVideo, removeLiveAdVideo, saveLiveAdSettings, startLiveAdUpload } from "@/app/actions/admin-live-ad";

const input = "h-10 rounded-lg border border-white/10 bg-white/5 px-3 text-sm text-white focus-visible:border-teal-400/60 focus-visible:outline-none";

/** SuperAdmin › Live panel: switch, dates, words, and the videos it plays. */
export function LiveAdEditor({ initial, launched }: { initial: LiveAd; launched: boolean }) {
  const router = useRouter();
  const [ad, setAd] = useState(initial);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  const [upload, setUpload] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [removing, setRemoving] = useState<string | null>(null);

  const save = (next = ad) => start(async () => {
    const r = await saveLiveAdSettings(next);
    setMsg(r.ok ? { ok: true, text: "Saved. Churches see it within a minute." } : { ok: false, text: r.error });
    router.refresh();
  });

  async function onFile(file: File | undefined) {
    if (!file) return;
    setMsg(null);
    setUpload("Preparing...");
    try {
      const s = await startLiveAdUpload(file.type, file.size);
      if (!s.ok) { setMsg({ ok: false, text: s.error }); return; }
      await new Promise<void>((resolve, reject) => {
        const x = new XMLHttpRequest();
        x.open("PUT", s.url);
        x.setRequestHeader("Content-Type", s.contentType);
        x.upload.onprogress = (e) => { if (e.lengthComputable) setUpload(`Uploading ${Math.round((e.loaded / e.total) * 100)}%`); };
        x.onload = () => (x.status >= 200 && x.status < 300 ? resolve() : reject(new Error(`Upload failed (${x.status})`)));
        x.onerror = () => reject(new Error("Upload failed. Check the connection and try again."));
        x.send(file);
      });
      setUpload("Adding...");
      const r = await addLiveAdVideo(s.publicUrl, title || file.name.replace(/\.[^.]+$/, ""));
      if (!r.ok) { setMsg({ ok: false, text: r.error }); return; }
      setTitle("");
      setMsg({ ok: true, text: "Video added." });
      router.refresh();
      setAd((a) => ({ ...a, videos: [...a.videos, { id: "new", url: s.publicUrl, title: title || file.name }] }));
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setUpload(null);
    }
  }

  async function remove(id: string) {
    if (!confirm("Remove this video from the panel? The file is deleted.")) return;
    setRemoving(id);
    try {
      const r = await removeLiveAdVideo(id);
      if (!r.ok) setMsg({ ok: false, text: r.error });
      else { setAd((a) => ({ ...a, videos: a.videos.filter((v) => v.id !== id) })); router.refresh(); }
    } finally {
      setRemoving(null);
    }
  }

  const move = (i: number, d: -1 | 1) => {
    const v = [...ad.videos];
    const j = i + d;
    if (j < 0 || j >= v.length) return;
    [v[i], v[j]] = [v[j], v[i]];
    const next = { ...ad, videos: v };
    setAd(next);
    save(next);
  };

  return (
    <div className="mt-6 grid gap-4">
      {!launched && <p className="rounded-lg border border-amber-400/40 bg-amber-400/10 p-3 text-sm text-amber-200">WorshipHQ Live is not launched yet, so churches do not see the panel even when it is on. Launch it in Pricing › Promotions.</p>}

      <section className="rounded-2xl border border-white/10 bg-white/[0.03] p-5">
        <label className="flex items-center gap-2 text-sm font-semibold text-white">
          <input type="checkbox" checked={ad.on} onChange={(e) => setAd({ ...ad, on: e.target.checked })} className="size-4 accent-teal-400" /> Show the panel in church dashboards
        </label>
        <p className="mt-1 text-sm text-white/50">A small panel on the right of large screens, playing the videos below without sound. Each person can shrink it to a tab. Phones and tablets get a banner under the tips on the dashboard instead.</p>
        <div className="mt-4 flex flex-wrap gap-3">
          <label className="grid gap-1 text-xs text-white/60">From<input type="date" value={ad.start} onChange={(e) => setAd({ ...ad, start: e.target.value })} className={input} /></label>
          <label className="grid gap-1 text-xs text-white/60">Until (last day) · empty = no end<input type="date" value={ad.end ?? ""} onChange={(e) => setAd({ ...ad, end: e.target.value || null })} className={input} /></label>
        </div>
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <label className="grid gap-1 text-xs text-white/60">Title<input value={ad.title} maxLength={60} onChange={(e) => setAd({ ...ad, title: e.target.value })} className={input} /></label>
          <label className="grid gap-1 text-xs text-white/60">Button<input value={ad.button} maxLength={30} onChange={(e) => setAd({ ...ad, button: e.target.value })} className={input} /></label>
          <label className="grid gap-1 text-xs text-white/60 sm:col-span-2">Text<input value={ad.text} maxLength={220} onChange={(e) => setAd({ ...ad, text: e.target.value })} className={input} /></label>
          <label className="grid gap-1 text-xs text-white/60 sm:col-span-2">Button opens (a page of ours like /live, or an https link)<input value={ad.link} onChange={(e) => setAd({ ...ad, link: e.target.value })} className={input} /></label>
        </div>
        <div className="mt-4 flex items-center gap-3">
          <button onClick={() => save()} disabled={pending} className="flex h-10 items-center gap-2 rounded-lg bg-teal-500 px-4 text-sm font-semibold text-white hover:bg-teal-400 disabled:opacity-60">
            {pending && <Loader2 className="size-4 animate-spin" />} {pending ? "Saving..." : "Save"}
          </button>
          {msg && <span className={`text-sm ${msg.ok ? "text-teal-300" : "text-red-300"}`}>{msg.text}</span>}
        </div>
      </section>

      <section className="rounded-2xl border border-white/10 bg-white/[0.03] p-5">
        <h2 className="font-semibold text-white">Videos ({ad.videos.length} of 8)</h2>
        <p className="mt-1 text-sm text-white/50">They play one after another, muted, in this order. MP4, under 40 MB; 10 to 20 seconds and upright or square looks best. With no videos, the panel plays a built-in animated promo of WorshipHQ Live instead.</p>
        <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {ad.videos.map((v, i) => (
            <div key={v.id + i} className="overflow-hidden rounded-xl border border-white/10 bg-black/30">
              <video src={v.url} muted loop playsInline autoPlay className="aspect-video w-full bg-black object-cover" />
              <div className="flex items-center gap-1 p-2 text-xs text-white/80">
                <span className="min-w-0 flex-1 truncate">{v.title || "Untitled"}</span>
                <button onClick={() => move(i, -1)} disabled={i === 0 || pending} title="Earlier" className="rounded p-1 hover:bg-white/10 disabled:opacity-30"><ArrowUp className="size-3.5" /></button>
                <button onClick={() => move(i, 1)} disabled={i === ad.videos.length - 1 || pending} title="Later" className="rounded p-1 hover:bg-white/10 disabled:opacity-30"><ArrowDown className="size-3.5" /></button>
                <button onClick={() => remove(v.id)} disabled={removing === v.id} title="Remove" className="rounded p-1 text-red-300 hover:bg-red-500/15 disabled:opacity-50">
                  {removing === v.id ? <Loader2 className="size-3.5 animate-spin" /> : <Trash2 className="size-3.5" />}
                </button>
              </div>
            </div>
          ))}
        </div>
        <div className="mt-4 flex flex-wrap items-end gap-3">
          <label className="grid gap-1 text-xs text-white/60">Name (optional)<input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Voice assistant finds a verse" className={`${input} w-72`} /></label>
          <label className={`flex h-10 cursor-pointer items-center gap-2 rounded-lg border border-white/15 px-4 text-sm font-semibold text-white hover:bg-white/10 ${upload ? "pointer-events-none opacity-60" : ""}`}>
            {upload ? <Loader2 className="size-4 animate-spin" /> : <Upload className="size-4" />} {upload ?? "Upload a video"}
            <input type="file" accept="video/mp4,video/webm" className="sr-only" disabled={!!upload} onChange={(e) => { void onFile(e.target.files?.[0]); e.target.value = ""; }} />
          </label>
        </div>
      </section>
    </div>
  );
}
