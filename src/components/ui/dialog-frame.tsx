"use client";

import { useEffect, useState, type ReactNode } from "react";
import { AnimatePresence, motion, useDragControls, useReducedMotion, type PanInfo } from "motion/react";
import { cn } from "@/lib/utils";

/** True below the sm breakpoint (phones), where dialogs become bottom sheets. */
function usePhone() {
  const [phone, setPhone] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 639px)");
    const on = () => setPhone(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return phone;
}

// A sheet settles like a physical object: quick, no bounce (critically damped).
const SHEET_SPRING = { type: "spring", stiffness: 420, damping: 42, mass: 0.9 } as const;

/**
 * The frame every dialog shares. Desktop: a centred card. Phone: a bottom sheet that slides up, follows the finger
 * when dragged by its handle or header, and closes on a pull down or a downward flick. A drag that is let go early
 * springs back. Scrolling the content never drags the sheet.
 */
export function DialogFrame({
  open,
  onClose,
  canClose = true,
  labelledBy,
  label,
  className,
  header,
  bare = false,
  z = "z-50",
  children,
}: {
  open: boolean;
  onClose: () => void;
  /** False while a save runs: the backdrop, a drag and Escape do nothing. */
  canClose?: boolean;
  labelledBy?: string;
  /** Used instead of labelledBy when the dialog has no visible title element to point at. */
  label?: string;
  /** The content brings its own padding, header and scroll area (the frame adds none). */
  bare?: boolean;
  /** Stacking layer for dialogs that must sit above others. */
  z?: string;
  /** Width classes for the desktop card, e.g. "sm:max-w-md". */
  className?: string;
  /** The title row. On phones this is also a drag handle. */
  header?: ReactNode;
  children: ReactNode;
}) {
  const phone = usePhone();
  const reduce = useReducedMotion();
  const drag = useDragControls();

  useEffect(() => {
    if (!open || !phone) return;
    // Stop the page behind the sheet from scrolling (iOS ignores overflow on body alone for touch).
    const html = document.documentElement;
    const prev = html.style.overflow;
    html.style.overflow = "hidden";
    return () => { html.style.overflow = prev; };
  }, [open, phone]);

  function endDrag(_: unknown, info: PanInfo) {
    if (!canClose) return;
    if (info.offset.y > 110 || info.velocity.y > 600) onClose();
  }

  const sheetMotion = reduce
    ? { initial: { opacity: 0 }, animate: { opacity: 1 }, exit: { opacity: 0 }, transition: { duration: 0.15 } }
    : { initial: { y: "100%" }, animate: { y: 0 }, exit: { y: "100%", transition: { duration: 0.22, ease: [0.32, 0.72, 0, 1] as const } }, transition: SHEET_SPRING };
  const cardMotion = reduce
    ? { initial: { opacity: 0 }, animate: { opacity: 1 }, exit: { opacity: 0 }, transition: { duration: 0.15 } }
    : { initial: { opacity: 0, y: 12, scale: 0.98 }, animate: { opacity: 1, y: 0, scale: 1 }, exit: { opacity: 0, scale: 0.98, transition: { duration: 0.12 } }, transition: { duration: 0.22, ease: [0.22, 1, 0.36, 1] as const } };

  return (
    <AnimatePresence>
      {open && (
        <>
          <motion.div
            key="backdrop"
            data-esc="handled"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
            className={cn("fixed inset-0 bg-black/50 backdrop-blur-sm ios:bg-black/35 ios:backdrop-blur-md android:bg-black/40 android:backdrop-blur-[6px]", z === "z-50" ? "z-40" : z)}
            onClick={() => canClose && onClose()}
          />
          {phone ? (
            <motion.div
              key="sheet"
              role="dialog"
              aria-modal="true"
              aria-labelledby={labelledBy} aria-label={labelledBy ? undefined : label}
              tabIndex={-1}
              {...sheetMotion}
              drag="y"
              dragListener={false}
              dragControls={drag}
              dragConstraints={{ top: 0, bottom: 0 }}
              dragElastic={{ top: 0.05, bottom: 1 }}
              dragSnapToOrigin
              onDragEnd={endDrag}
              className={cn(
                z,
                "fixed inset-x-0 bottom-0 flex max-h-[92dvh] flex-col rounded-t-2xl border border-b-0 border-line bg-surface shadow-2xl outline-none",
                "ios:rounded-t-[22px] ios:bg-surface/90 ios:backdrop-blur-2xl ios:backdrop-saturate-150",
                "android:rounded-t-[28px] android:bg-surface/95 android:backdrop-blur-xl",
              )}
            >
              <div
                className={cn("shrink-0 cursor-grab touch-none pt-2.5 active:cursor-grabbing", header ? "px-4" : "pb-1")}
                onPointerDown={(e) => { if (!(e.target as HTMLElement).closest("button")) drag.start(e); }}
              >
                <div className={cn("mx-auto h-1.5 w-10 rounded-full bg-ink-faint/40", header && "mb-3")} aria-hidden />
                {header}
              </div>
              <div className={cn("min-h-0 flex-1 overscroll-contain", bare ? "flex flex-col overflow-hidden pb-safe" : "overflow-y-auto px-4 pb-[calc(1.5rem+env(safe-area-inset-bottom,0px))]")}>
                {children}
              </div>
            </motion.div>
          ) : (
            <div key="card-wrap" className={cn("pointer-events-none fixed inset-0 grid place-items-center p-4", z)}>
              <motion.div
                role="dialog"
                aria-modal="true"
                aria-labelledby={labelledBy} aria-label={labelledBy ? undefined : label}
                tabIndex={-1}
                {...cardMotion}
                className={cn(
                  "pointer-events-auto max-h-[90dvh] w-full overflow-y-auto overscroll-contain rounded-2xl border border-line bg-surface p-6 shadow-2xl outline-none",
                  bare && "flex flex-col overflow-hidden p-0",
                  className,
                )}
              >
                {header}
                {children}
              </motion.div>
            </div>
          )}
        </>
      )}
    </AnimatePresence>
  );
}
