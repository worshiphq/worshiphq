import { useEffect, useRef, useState } from "react";
import { mediaUrl } from "../lib/media-src";
import { cachedThumb, forgetThumb, isLocalFile, requestThumb } from "../lib/thumbs";

/**
 * A small picture of a picture or video, for lists. Reads a small cached thumbnail instead of the original file, and
 * only once it is on screen (see lib/thumbs.ts). Fills its box.
 */
export function MediaThumb({ path, kind, fit = "cover", className = "" }: { path: string; kind: "image" | "video"; fit?: "cover" | "contain"; className?: string }) {
  const local = isLocalFile(path);
  const box = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState(!local);
  const [src, setSrc] = useState<string | null>(() => (local ? cachedThumb(path) : null));
  const [useOriginal, setUseOriginal] = useState(false);
  const [again, setAgain] = useState(0);

  // On screen (or about to be).
  useEffect(() => {
    if (!local || seen) return;
    const el = box.current;
    if (!el || typeof IntersectionObserver === "undefined") { setSeen(true); return; }
    const io = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) { setSeen(true); io.disconnect(); } }, { rootMargin: "300px" });
    io.observe(el);
    return () => io.disconnect();
  }, [local, seen]);

  useEffect(() => {
    if (!local) return;
    setUseOriginal(false);
    const have = cachedThumb(path);
    setSrc(have);
    if (have || !seen) return;
    let off = false;
    requestThumb(path, kind).then((file) => { if (off) return; if (file) setSrc(mediaUrl(file)); else setUseOriginal(true); });
    return () => { off = true; };
  }, [path, kind, seen, local, again]);

  const fill = { objectFit: fit } as const;
  let inner;
  if (!local) {
    inner = kind === "video"
      ? <video src={mediaUrl(path) + "#t=0.5"} muted preload="metadata" playsInline className="h-full w-full" style={fill} />
      : <img src={mediaUrl(path)} alt="" loading="lazy" className="h-full w-full" style={fill} />;
  } else if (src) {
    // The thumbnail file was deleted (cleaning the disk): make it again.
    inner = <img src={src} alt="" decoding="async" className="h-full w-full" style={fill} onError={() => { forgetThumb(path); setSrc(null); setAgain((n) => n + 1); }} />;
  } else if (useOriginal && kind === "image") {
    inner = <img src={mediaUrl(path)} alt="" loading="lazy" decoding="async" className="h-full w-full" style={fill} />;
  } else {
    inner = <div className={`h-full w-full bg-surface-5/60 ${useOriginal ? "" : "animate-pulse"}`} />;
  }
  return <div ref={box} className={`relative h-full w-full overflow-hidden ${className}`}>{inner}</div>;
}
