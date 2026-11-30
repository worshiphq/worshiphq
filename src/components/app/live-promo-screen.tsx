"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import Image from "next/image";

/**
 * A built-in animated promo of WorshipHQ Live: a laptop whose screen moves through the app (songs, then sermon notes),
 * with a caption for each, and a projector line that "sends" to the big screen. No video to upload. Respects reduced
 * motion (holds the first scene).
 */
const SCENES = [
  { src: "/marketing/live/live-songs.webp", caption: "Songs on the big screen in one click", alt: "WorshipHQ Live showing the hymn Amazing Grace in Preview and on the live screen" },
  { src: "/marketing/live/live-notes.webp", caption: "Sermon points on the screen as you preach", alt: "Sermon notes in WorshipHQ Live, with a point on the live screen" },
];

const reduce = () => (typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) || false;
const noop = () => () => {};

export function LivePromoScreen({ compact = false }: { compact?: boolean }) {
  const still = useSyncExternalStore(noop, reduce, () => true);
  const [i, setI] = useState(0);
  useEffect(() => {
    if (still) return;
    const t = window.setInterval(() => setI((n) => (n + 1) % SCENES.length), 3800);
    return () => window.clearInterval(t);
  }, [still]);

  return (
    <div className={`whq-promo relative isolate overflow-hidden bg-gradient-to-b from-slate-900 to-slate-800 ${compact ? "aspect-[16/9]" : "aspect-[4/5]"}`}>
      <style>{CSS}</style>
      {/* The laptop */}
      <div className={`absolute left-1/2 -translate-x-1/2 ${compact ? "top-[10%] w-[78%]" : "top-[14%] w-[88%]"}`}>
        <div className="relative rounded-t-lg border-[5px] border-b-0 border-slate-950 bg-black shadow-2xl">
          <div className="relative aspect-[16/10] overflow-hidden">
            {SCENES.map((s, n) => (
              <Image
                key={n}
                src={s.src}
                alt={s.alt}
                fill
                sizes="300px"
                className={`object-cover transition-opacity duration-700 ${n === i ? "opacity-100" : "opacity-0"} ${n === i && !still ? "whq-kb" : ""}`}
              />
            ))}
            {/* "Go live" pulse on the screen */}
            {!still && <span className="whq-live absolute right-1.5 top-1.5 rounded bg-red-600 px-1 text-[7px] font-bold uppercase tracking-wider text-white">Live</span>}
          </div>
        </div>
        <div className="mx-auto h-1.5 w-[112%] -translate-x-[5.5%] rounded-b-md bg-slate-400" />
      </div>
      {/* Caption */}
      <p key={i} className={`whq-cap absolute inset-x-3 text-center font-semibold leading-snug text-white ${compact ? "bottom-2 text-[11px]" : "bottom-4 text-sm"}`}>
        {SCENES[i].caption}
      </p>
    </div>
  );
}

const CSS = `
.whq-promo .whq-kb{animation:whqKb 3.8s ease-out both}
@keyframes whqKb{from{transform:scale(1.08) translate(1.5%,1%)}to{transform:scale(1) translate(0,0)}}
.whq-promo .whq-cap{animation:whqCap .6s ease-out both}
@keyframes whqCap{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}
.whq-promo .whq-live{animation:whqLive 1.6s ease-in-out infinite}
@keyframes whqLive{50%{opacity:.35}}
@media (prefers-reduced-motion: reduce){.whq-promo *{animation:none!important}}
`;
