import { create } from "zustand";
import type { Slide } from "../types";
import { useProjectionStore } from "./projection-store";
import { useThemeStore, ownBackground } from "./theme-store";
import { themeKindFor } from "../lib/themes";
import { noteSongShown } from "../lib/ccli";
import { latestSlides, sameSlides } from "../lib/latest";

/**
 * Preview and Live, like EasyWorship: clicking a song, verse, picture or background puts it in Preview;
 * Enter or double-click sends it Live. In the Live list, one click shows that slide.
 */
export interface SlideSet {
  title: string;
  slides: Slide[];
  index: number;
  /** Set when the slides are a song from the library (so a picked background is remembered for it). */
  songId?: string;
}

interface ShowState {
  preview: SlideSet | null;
  live: SlideSet | null;
  /** Put something in Preview (nothing changes on the big screen). */
  setPreview: (title: string, slides: Slide[], index?: number, songId?: string) => void;
  setPreviewIndex: (index: number) => void;
  /** Preview → Live (the chosen slide, or the one picked in Preview). */
  sendPreviewLive: (index?: number) => void;
  /** Show one of the slides in the Live list. */
  liveGo: (index: number) => void;
  /** Move through the Live list (arrow keys). */
  liveStep: (delta: 1 | -1) => void;
  /** Timed slides: move on by themselves every few seconds (0 = off), going round again if loop. */
  auto: { seconds: number; loop: boolean };
  setAuto: (a: { seconds: number; loop: boolean }) => void;
}

let autoTimer: number | null = null;

const isDesktop = () => typeof window !== "undefined" && !!(window as any).__TAURI_INTERNALS__;

/** The schedule's copy of the song is brought up to date too, so it still knows what is on screen. */
function keepScheduleInStep(songId: string, slides: Slide[]) {
  const p = useProjectionStore.getState();
  p.serviceItems.forEach((it, i) => { if (it.data?.songId === songId) p.updateServiceItem(i, { slides }); });
}

function show(slide: Slide) {
  const p = useProjectionStore.getState();
  if (isDesktop() && !p.projectionOpen) p.openProjection();
  p.goLive(slide);
}

export const useShowStore = create<ShowState>()((set, get) => ({
  preview: null,
  live: null,
  setPreview: (title, slides, index = 0, songId) => set({ preview: slides.length ? { title, slides, index: Math.max(0, Math.min(index, slides.length - 1)), songId } : null }),
  setPreviewIndex: (index) => set((s) => (s.preview ? { preview: { ...s.preview, index: Math.max(0, Math.min(index, s.preview.slides.length - 1)) } } : s)),
  sendPreviewLive: (index) => {
    let p = get().preview;
    if (!p) return;
    // Sending again brings the latest version: a song edited since it was put in Preview is shown as it is now.
    if (p.songId) {
      const slides = latestSlides(p.slides, p.songId);
      if (!sameSlides(slides, p.slides)) { p = { ...p, slides }; keepScheduleInStep(p.songId!, slides); }
    }
    const i = Math.min(index ?? p.index, p.slides.length - 1);
    set({ live: { ...p, index: i }, preview: { ...p, index: i } });
    show(p.slides[i]);
    if (p.songId) noteSongShown(p.songId);
  },
  liveGo: (index) => {
    let l = get().live;
    if (!l || !l.slides[index]) return;
    // Clicking a slide in the Live list again also brings the latest version of a song.
    if (l.songId) {
      const slides = latestSlides(l.slides, l.songId);
      if (!sameSlides(slides, l.slides)) { l = { ...l, slides }; keepScheduleInStep(l.songId!, slides); }
    }
    const at = Math.min(index, l.slides.length - 1);
    set({ live: { ...l, index: at } });
    show(l.slides[at]);
  },
  auto: { seconds: 0, loop: true },
  setAuto: (auto) => {
    set({ auto });
    if (autoTimer) window.clearInterval(autoTimer);
    autoTimer = null;
    if (auto.seconds > 0) {
      autoTimer = window.setInterval(() => {
        const l = get().live;
        if (!l || l.slides.length < 2) return;
        if (l.index + 1 < l.slides.length) get().liveGo(l.index + 1);
        else if (get().auto.loop) get().liveGo(0);
        else get().setAuto({ ...get().auto, seconds: 0 });
      }, auto.seconds * 1000);
    }
  },
  liveStep: (delta) => {
    const l = get().live;
    if (!l) return;
    const i = l.index + delta;
    if (i >= 0 && i < l.slides.length) get().liveGo(i);
  },
}));

const LAST_BG = "whq-last-background";

/** The background last shown on the big screen (it comes back when the app opens). */
export function lastBackground(): NonNullable<Slide["background"]> | null {
  try { return JSON.parse(localStorage.getItem(LAST_BG) ?? "null"); } catch { return null; }
}

useProjectionStore.subscribe((state, prev) => {
  const slide = state.currentSlide;
  if (!slide || slide === prev.currentSlide || slide.media || slide.type === "logo") return;
  const bg = ownBackground(slide) ?? (slide.style?.background ? { kind: slide.style.background.kind, value: slide.style.background.value } : null)
    ?? (() => { const st = useThemeStore.getState().themes[themeKindFor(slide.type)]; return st ? { kind: st.background.kind, value: st.background.value } : null; })();
  if (bg) { try { localStorage.setItem(LAST_BG, JSON.stringify(bg)); } catch { /* ignore */ } }
});

// Something went on screen another way (voice assistant, schedule, keyboard): keep the Live list in step.
useProjectionStore.subscribe((state, prev) => {
  if (state.currentSlide === prev.currentSlide) return;
  // The screen was cleared (Clear): empty the Live panel too, so the operator isn't left looking at
  // slides that are no longer on the screen. (Black keeps the slide, so it comes back — left alone here.)
  if (!state.currentSlide) {
    if (!state.isLive) useShowStore.setState({ live: null });
    return;
  }
  const slide = state.currentSlide;
  const { live } = useShowStore.getState();
  const at = live?.slides.findIndex((s) => s === slide || (s.content.primaryText === slide.content.primaryText && s.label === slide.label)) ?? -1;
  if (live && at >= 0) {
    if (at !== live.index) useShowStore.setState({ live: { ...live, index: at } });
    return;
  }
  // Was it one of the schedule's items? Then the Live list shows that whole item.
  const item = state.serviceItems.find((it) => it.slides?.includes(slide));
  if (item?.slides) {
    useShowStore.setState({ live: { title: item.title, slides: item.slides, index: item.slides.indexOf(slide), songId: item.data?.songId } });
    if (item.data?.songId) noteSongShown(item.data.songId);
    return;
  }
  useShowStore.setState({ live: { title: slide.label ?? slide.content.secondaryText ?? "On screen", slides: [slide], index: 0 } });
});
