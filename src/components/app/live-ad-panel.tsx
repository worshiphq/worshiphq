"use client";

import { useState, useSyncExternalStore } from "react";
import { usePathname } from "next/navigation";
import { MonitorPlay, X } from "lucide-react";
import { LivePromoScreen } from "@/components/app/live-promo-screen";

type Video = { id: string; url: string; title: string };
type Ad = { title: string; text: string; button: string; link: string; videos: Video[] };

const KEY = "whq-live-panel";
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => { listeners.add(fn); return () => listeners.delete(fn); };
const read = () => { try { return localStorage.getItem(KEY) === "small"; } catch { return false; } };
const setSmall = (v: boolean) => {
  try { localStorage.setItem(KEY, v ? "small" : "open"); } catch { /* not remembered in a private window */ }
  listeners.forEach((l) => l());
};
const reducedMotion = () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/**
 * The WorshipHQ Live panel (SuperAdmin › Live panel): muted videos of the app in use, one after another, bottom right
 * on large screens (above the Recycle bin and Tips in the dashboard; `site` for the website). Shrinks to a tab and
 * remembers that on this computer. Never shown on phones or tablets.
 */
export function LiveAdPanel({ ad, site = false }: { ad: Ad; site?: boolean }) {
  // In the dashboard the Recycle bin and Tips buttons sit at the bottom right, so the panel sits above them.
  const pos = site ? "bottom-5 right-5" : "bottom-[10.5rem] right-5";
  const small = useSyncExternalStore(subscribe, read, () => true);
  const pathname = usePathname();
  const [i, setI] = useState(0);
  const video = ad.videos[i % ad.videos.length];
  const external = /^https:\/\//.test(ad.link);

  // On the website's homepage and the WorshipHQ Live page the page itself already shows all of this.
  if (site && (pathname === "/" || pathname === "/live")) return null;

  if (small) {
    return (
      <button
        type="button"
        onClick={() => setSmall(false)}
        className={`fixed ${pos} z-30 hidden items-center gap-2 rounded-full border border-line bg-surface px-4 py-2 text-sm font-semibold text-ink shadow-lg hover:bg-surface-2 xl:flex`}
      >
        <MonitorPlay className="size-4 text-primary" aria-hidden /> {ad.title}
      </button>
    );
  }

  return (
    <aside aria-label={ad.title} className={`fixed ${pos} z-30 hidden w-64 overflow-hidden rounded-2xl border border-line bg-surface shadow-2xl xl:block`}>
      <button type="button" onClick={() => setSmall(true)} aria-label="Shrink this panel" title="Shrink" className="absolute right-2 top-2 z-10 rounded-full bg-black/50 p-1 text-white hover:bg-black/70">
        <X className="size-3.5" />
      </button>
      {!video && <LivePromoScreen compact />}
      {video && (
        <video
          key={video.id}
          src={video.url}
          muted
          playsInline
          autoPlay={!reducedMotion()}
          controls={reducedMotion()}
          loop={ad.videos.length === 1}
          onEnded={() => setI((n) => n + 1)}
          aria-label={video.title || ad.title}
          className="aspect-[16/9] w-full bg-black object-cover"
        />
      )}
      <div className="p-3.5">
        <p className="flex items-center gap-1.5 font-display text-sm font-bold text-ink"><MonitorPlay className="size-4 text-primary" aria-hidden /> {ad.title}</p>
        {ad.text && <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-ink-muted">{ad.text}</p>}
        {ad.videos.length > 1 && (
          <div className="mt-2 flex gap-1" aria-hidden>
            {ad.videos.map((v, n) => <span key={v.id + n} className={`h-1 flex-1 rounded-full ${n === i % ad.videos.length ? "bg-primary" : "bg-line"}`} />)}
          </div>
        )}
        <a href={ad.link} {...(external ? { target: "_blank", rel: "noopener" } : {})} className="mt-3 block rounded-lg bg-primary px-3 py-2 text-center text-xs font-bold text-white hover:opacity-90">
          {ad.button}
        </a>
      </div>
    </aside>
  );
}
