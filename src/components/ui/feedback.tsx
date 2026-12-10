"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { CheckCircle2, AlertTriangle, Info, X } from "lucide-react";
import { CometSpinner } from "@/components/ui/comet-spinner";

type ToastType = "success" | "error" | "info";
interface Toast {
  id: number;
  type: ToastType;
  message: string;
}

interface FeedbackApi {
  /** Show a transient toast. */
  toast: (message: string, type?: ToastType) => void;
  /** Show the full-screen busy overlay with a message. */
  showBusy: (message?: string) => void;
  /** Hide the busy overlay. */
  hideBusy: () => void;
  /**
   * Run an async action with overlay + success/error toast.
   * Returns the action's result (or undefined on error).
   */
  run: <T>(
    fn: () => Promise<T>,
    opts?: { pending?: string; success?: string; error?: string },
  ) => Promise<T | undefined>;
}

const FeedbackContext = createContext<FeedbackApi | null>(null);

/** Set by the mounted provider so plain event handlers can toast without a hook. */
let activeToast: FeedbackApi["toast"] | null = null;

/**
 * After a new version goes live, a page opened before it calls server actions that no longer exist
 * ("Server Action ... was not found on the server"). Reload once so the person gets the new version,
 * instead of showing that message. Guarded so it can never loop.
 */
export function isStaleDeploy(message: unknown) {
  return typeof message === "string" && /Server Action .* (was )?not found|Failed to find Server Action|older or newer deployment/i.test(message);
}
function reloadForUpdate() {
  try {
    const last = Number(sessionStorage.getItem("whq_update_reload") || 0);
    if (Date.now() - last < 60_000) return false;
    sessionStorage.setItem("whq_update_reload", String(Date.now()));
  } catch { /* storage blocked: still reload once */ }
  window.location.reload();
  return true;
}

/** Show a toast from anywhere on the client (no-op if no provider is mounted). */
export function toastNow(message: string, type: ToastType = "info") {
  activeToast?.(message, type);
}

export function useFeedback(): FeedbackApi {
  const ctx = useContext(FeedbackContext);
  if (!ctx) throw new Error("useFeedback must be used within <FeedbackProvider>");
  return ctx;
}

export function FeedbackProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [busy, setBusy] = useState<{ visible: boolean; message: string }>({
    visible: false,
    message: "",
  });
  const idRef = useRef(0);

  const toast = useCallback((message: string, type: ToastType = "info") => {
    if (isStaleDeploy(message)) {
      // An old page after an update: say so plainly and load the new version.
      message = "WorshipHQ was just updated. Refreshing the page, then please try again.";
      type = "info";
      setTimeout(reloadForUpdate, 1200);
    }
    const id = ++idRef.current;
    setToasts((t) => [...t, { id, type, message }]);
    // Longer messages stay up a little longer so they can actually be read.
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), Math.min(7000, Math.max(3500, message.length * 60)));
  }, []);

  // Stale-version errors that no code caught (a form action, a background call) also trigger the refresh.
  useEffect(() => {
    const onRejection = (e: PromiseRejectionEvent) => {
      const msg = (e.reason as Error)?.message ?? String(e.reason ?? "");
      if (isStaleDeploy(msg)) { e.preventDefault(); toast(msg); }
    };
    const onError = (e: ErrorEvent) => { if (isStaleDeploy(e.message)) { e.preventDefault(); toast(e.message); } };
    window.addEventListener("unhandledrejection", onRejection);
    window.addEventListener("error", onError);
    // Buttons that catch their own errors (and show them inline) never reach the listeners above, so also watch
    // the responses: Next marks an unknown server action with this header. One wrapper, installed once.
    const w = window as Window & { __whqFetchWrapped?: boolean };
    if (!w.__whqFetchWrapped) {
      w.__whqFetchWrapped = true;
      const original = window.fetch.bind(window);
      window.fetch = async (...args: Parameters<typeof fetch>) => {
        const res = await original(...args);
        if (res.headers.get("x-nextjs-action-not-found") === "1") activeToast?.("Server Action was not found on the server");
        return res;
      };
    }
    return () => { window.removeEventListener("unhandledrejection", onRejection); window.removeEventListener("error", onError); };
  }, [toast]);

  useEffect(() => {
    activeToast = toast;
    return () => { if (activeToast === toast) activeToast = null; };
  }, [toast]);

  const showBusy = useCallback((message = "Working…") => setBusy({ visible: true, message }), []);
  const hideBusy = useCallback(() => setBusy((b) => ({ ...b, visible: false })), []);

  const run = useCallback<FeedbackApi["run"]>(
    async (fn, opts) => {
      setBusy({ visible: true, message: opts?.pending ?? "Working…" });
      try {
        const result = await fn();
        setBusy((b) => ({ ...b, visible: false }));
        if (opts?.success) toast(opts.success, "success");
        return result;
      } catch (e) {
        setBusy((b) => ({ ...b, visible: false }));
        toast(opts?.error ?? (e as Error)?.message ?? "Something went wrong", "error");
        return undefined;
      }
    },
    [toast],
  );

  return (
    <FeedbackContext.Provider value={{ toast, showBusy, hideBusy, run }}>
      {children}

      {/* ── Busy overlay ── */}
      <AnimatePresence>
        {busy.visible && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15 }}
            className="fixed inset-0 z-[100] grid place-items-center bg-black/40 backdrop-blur-sm"
          >
            <motion.div
              initial={{ scale: 0.92, y: 8 }}
              animate={{ scale: 1, y: 0 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="flex flex-col items-center gap-4 rounded-2xl bg-white px-10 py-8 shadow-2xl"
            >
              <CometSpinner className="size-12 text-primary-bright" />
              <p className="text-sm font-medium text-[#1c1a16]">{busy.message}</p>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ── Toasts ── */}
      <div className="pointer-events-none fixed inset-x-0 bottom-[calc(1rem+env(safe-area-inset-bottom,0px))] z-[110] flex flex-col items-center gap-2 px-4">
        <AnimatePresence>
          {toasts.map((t) => (
            <ToastCard key={t.id} toast={t} onClose={() => setToasts((x) => x.filter((y) => y.id !== t.id))} />
          ))}
        </AnimatePresence>
      </div>
    </FeedbackContext.Provider>
  );
}

const TOAST_STYLES: Record<ToastType, { icon: typeof Info; cls: string }> = {
  success: { icon: CheckCircle2, cls: "border-emerald-200 bg-white text-emerald-800" },
  error: { icon: AlertTriangle, cls: "border-red-200 bg-white text-red-800" },
  info: { icon: Info, cls: "border-slate-200 bg-white text-slate-800" },
};

function ToastCard({ toast, onClose }: { toast: Toast; onClose: () => void }) {
  const { icon: Icon, cls } = TOAST_STYLES[toast.type];
  return (
    <motion.div
      layout
      initial={{ opacity: 0, y: 24, scale: 0.95 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: 12, scale: 0.95 }}
      transition={{ type: "spring", stiffness: 400, damping: 30 }}
      className={`pointer-events-auto flex items-center gap-2.5 rounded-xl border px-4 py-3 text-sm font-medium shadow-lg ${cls}`}
    >
      <Icon className="size-5 shrink-0" />
      <span>{toast.message}</span>
      <button onClick={onClose} className="ml-1 opacity-50 transition-opacity hover:opacity-100">
        <X className="size-4" />
      </button>
    </motion.div>
  );
}
