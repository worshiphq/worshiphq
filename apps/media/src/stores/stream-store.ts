import { create } from "zustand";
import { persist } from "zustand/middleware";

/** How the livestream overlay (the transparent lower-third for OBS / vMix) looks. */
export interface OverlayStyle {
  position: "top" | "middle" | "bottom";
  size: "s" | "m" | "l" | "xl";
  color: string;        // main words colour
  showRef: boolean;     // show the scripture reference line
  showSecond: boolean;  // show the second Bible version
  bar: boolean;         // a translucent bar behind the words (for busy backgrounds)
  uppercase: boolean;
  width: number;        // most the words may fill across (percent)
  font?: string;
}

export const DEFAULT_OVERLAY_STYLE: OverlayStyle = {
  position: "bottom", size: "m", color: "#ffffff", showRef: true, showSecond: true, bar: false, uppercase: false, width: 92,
};

function isTauri(): boolean {
  return typeof window !== "undefined" && !!(window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
}

async function pushStyle(style: OverlayStyle) {
  if (!isTauri()) return;
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("set_overlay_style", { style: JSON.stringify(style) });
  } catch { /* overlay not running yet */ }
}

interface StreamState {
  started: boolean;      // the overlay server is running this session
  everStarted: boolean;  // the church has used the overlay before → bring it back on launch
  port: number | null;
  style: OverlayStyle;
  setStyle: (patch: Partial<OverlayStyle>) => void;
  /** Starts the overlay server (if needed) and returns its port. */
  start: () => Promise<number | null>;
}

export const useStreamStore = create<StreamState>()(
  persist(
    (set, get) => ({
      started: false,
      everStarted: false,
      port: null,
      style: DEFAULT_OVERLAY_STYLE,

      setStyle: (patch) => {
        const style = { ...get().style, ...patch };
        set({ style });
        pushStyle(style);
      },

      start: async () => {
        if (!isTauri()) return null;
        try {
          const { invoke } = await import("@tauri-apps/api/core");
          const port = await invoke<number>("overlay_url");
          set({ started: true, everStarted: true, port });
          await pushStyle(get().style);
          // Show whatever is live right now on the overlay.
          const { useProjectionStore } = await import("./projection-store");
          useProjectionStore.getState().refreshLive();
          return port;
        } catch {
          return null;
        }
      },
    }),
    { name: "whq-stream", partialize: (s) => ({ style: s.style, everStarted: s.everStarted }) },
  ),
);
