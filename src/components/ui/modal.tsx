"use client";

import { useEffect, useId } from "react";
import { X } from "lucide-react";
import { DialogFrame } from "@/components/ui/dialog-frame";

export function Modal({
  open,
  onClose,
  title,
  description,
  wide,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  /** A wider dialog, for tables and wizards. */
  wide?: boolean;
  children: React.ReactNode;
}) {
  const titleId = useId();
  useEffect(() => {
    if (!open) return;
    // A dropdown or menu inside the dialog uses Escape for itself first; only an unused Escape closes the dialog.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  return (
    <DialogFrame open={open} onClose={onClose} labelledBy={titleId} className={wide ? "max-w-3xl" : "max-w-md"} header={
      <div className="mb-5 flex items-start justify-between gap-4">
        <div>
          <h2 id={titleId} className="font-display text-xl font-bold">{title}</h2>
          {description && <p className="mt-1 text-sm text-ink-muted">{description}</p>}
        </div>
        <button type="button" aria-label="Close" onClick={onClose} className="grid size-9 shrink-0 place-items-center rounded-lg text-ink-muted hover:bg-surface-2 active:bg-surface-2">
          <X className="size-5" aria-hidden />
        </button>
      </div>
    }>
      {children}
    </DialogFrame>
  );
}
