import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { Slide } from "../types";
import { themeKindFor, DEFAULT_THEMES, DEFAULT_TRANSITION, type SlideBackground, type SlideStyle, type ThemeKind, type Transition } from "../lib/themes";

interface ThemeState {
  themes: Record<ThemeKind, SlideStyle>;
  transition: Transition;
  setTransition: (t: Partial<Transition>) => void;
  update: (kind: ThemeKind, changes: Partial<SlideStyle>) => void;
  updateBackground: (kind: ThemeKind, changes: Partial<SlideBackground>) => void;
  updateSub: (kind: ThemeKind, changes: Partial<SlideStyle["sub"]>) => void;
  /** Copy one kind's look to the others. */
  copyTo: (from: ThemeKind, to: ThemeKind[]) => void;
  reset: (kind: ThemeKind) => void;
  /** Modes whose background was picked from the top bar: it replaces every slide's own background there. */
  override: Partial<Record<ThemeKind, boolean>>;
  setOverride: (kinds: ThemeKind[], on: boolean) => void;
}

/** The background a slide asks for itself, unless its mode has a background picked from the top bar. */
export function ownBackground(slide: { type: string; background?: unknown; notes?: boolean }): Slide["background"] | undefined {
  if (slide.notes) return slide.background as Slide["background"];
  return useThemeStore.getState().override[themeKindFor(slide.type)] ? undefined : (slide.background as Slide["background"]);
}

const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v));

export const useThemeStore = create<ThemeState>()(persist((set) => ({
  themes: clone(DEFAULT_THEMES),
  transition: { ...DEFAULT_TRANSITION },
  setTransition: (t) => set((st) => ({ transition: { ...st.transition, ...t } })),
  update: (kind, changes) => set((s) => ({ themes: { ...s.themes, [kind]: { ...s.themes[kind], ...changes } } })),
  updateBackground: (kind, changes) =>
    set((s) => ({ themes: { ...s.themes, [kind]: { ...s.themes[kind], background: { ...s.themes[kind].background, ...changes } } } })),
  updateSub: (kind, changes) =>
    set((s) => ({ themes: { ...s.themes, [kind]: { ...s.themes[kind], sub: { ...s.themes[kind].sub, ...changes } } } })),
  copyTo: (from, to) =>
    set((s) => {
      const themes = { ...s.themes };
      for (const k of to) themes[k] = { ...clone(s.themes[from]), sub: { ...s.themes[k].sub } };
      return { themes };
    }),
  override: {},
  setOverride: (kinds, on) => set((s) => ({ override: { ...s.override, ...Object.fromEntries(kinds.map((k) => [k, on])) } })),
  reset: (kind) => set((s) => ({ themes: { ...s.themes, [kind]: clone(DEFAULT_THEMES[kind]) } })),
}), {
  name: "whq-media-looks",
  version: 1,
  // New settings added later get their default values.
  merge: (persisted, current) => {
    const p = (persisted as Partial<ThemeState>)?.themes ?? {};
    const themes = { ...current.themes };
    for (const k of Object.keys(themes) as ThemeKind[]) {
      const saved = (p as Record<string, Partial<SlideStyle>>)[k];
      if (saved) themes[k] = { ...themes[k], ...saved, background: { ...themes[k].background, ...saved.background }, sub: { ...themes[k].sub, ...saved.sub } };
    }
    const transition = { ...DEFAULT_TRANSITION, ...((persisted as Partial<ThemeState>)?.transition ?? {}) };
    const override = { ...((persisted as Partial<ThemeState>)?.override ?? {}) };
    return { ...current, themes, transition, override };
  },
}));
