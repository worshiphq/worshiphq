"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import Image from "next/image";

/**
 * A built-in animated promo of WorshipHQ Live: real slides from the app (a song, a Bible verse, sermon points) as they
 * look on a church screen, one after another with a caption. No video to upload. Respects reduced motion (holds the
 * first slide).
 */
const SCENES = [
  { src: "/marketing/live/slide-song.webp", caption: "Songs on the screen in one click", alt: "The hymn Amazing Grace on a church screen, from WorshipHQ Live" },
  { src: "/marketing/live/slide-verse.webp", caption: "Any Bible verse in seconds", alt: "John 3:16 on a church screen, from WorshipHQ Live" },
  { src: "/marketing/live/slide-notes.webp", caption: "Sermon points on the screen", alt: "Sermon points on a church screen, from WorshipHQ Live" },
];

const reduce = () => (typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) || false;
const noop = () => () => {};

export function LivePromoScreen({ compact = false }: { compact?: boolean }) {
  const still = useSyncExternalStore(noop, reduce, () => true);
  const [i, setI] = useState(0);
  useEffect(() => {
    if (still) return;
    const t = window.setInterval(() => setI((n) => (n + 1) % SCENES.length), 3600);
    return () => window.clearInterval(t);
  }, [still]);

  return (
    <div className="whq-promo relative isolate overflow-hidden bg-slate-950">
      <style>{CSS}</style>
      <div className="relative aspect-[16/9] w-full overflow-hidden">
        {SCENES.map((s, n) => (
          <Image
            key={s.src}
            src={s.src}
            alt={s.alt}
            fill
            sizes="(max-width: 640px) 45vw, 260px"
            className={`object-cover transition-opacity duration-700 ${n === i ? "opacity-100" : "opacity-0"} ${n === i && !still ? "whq-kb" : ""}`}
          />
        ))}
        {!still && <span className="whq-live absolute left-1.5 top-1.5 rounded bg-red-600 px-1.5 py-px text-[8px] font-bold uppercase tracking-wider text-white">Live</span>}
      </div>
      <p key={i} className={`whq-cap bg-slate-950 px-2.5 py-1.5 text-center font-semibold leading-snug text-white ${compact ? "text-[11px]" : "text-xs"}`}>
        {SCENES[i].caption}
      </p>
    </div>
  );
}

const CSS = `
.whq-promo .whq-kb{animation:whqKb 3.6s ease-out both}
@keyframes whqKb{from{transform:scale(1.07)}to{transform:scale(1)}}
.whq-promo .whq-cap{animation:whqCap .5s ease-out both}
@keyframes whqCap{from{opacity:0}to{opacity:1}}
.whq-promo .whq-live{animation:whqLive 1.6s ease-in-out infinite}
@keyframes whqLive{50%{opacity:.35}}
@media (prefers-reduced-motion: reduce){.whq-promo *{animation:none!important}}
`;
