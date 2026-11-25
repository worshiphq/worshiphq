import { useMediaStore } from "../stores/media-store";
import { useProjectionStore } from "../stores/projection-store";

/** Counts each time a picture, video or sound from the library goes on the screen (for "most used"). */
export function startMediaUsage(): () => void {
  let last = "";
  return useProjectionStore.subscribe((s) => {
    const m = s.isLive && !s.isBlack ? s.currentSlide?.media : null;
    const src = m && m.kind !== "camera" ? m.src : "";
    if (src && src !== last) useMediaStore.getState().noteUsed(src);
    last = src;
  });
}
