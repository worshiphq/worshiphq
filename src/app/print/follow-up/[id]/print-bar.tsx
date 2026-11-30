"use client";

import { Printer, ArrowLeft } from "lucide-react";

/** Print and back, shown on screen only. */
export function PrintBar() {
  return (
    <div className="mx-auto mb-4 flex max-w-[210mm] items-center justify-between px-1 print:hidden">
      <button type="button" onClick={() => (history.length > 1 ? history.back() : window.close())} className="inline-flex items-center gap-1.5 text-sm text-neutral-600 hover:text-neutral-900">
        <ArrowLeft className="size-4" /> Back
      </button>
      <button type="button" onClick={() => window.print()} className="inline-flex items-center gap-2 rounded-lg bg-[#0d7377] px-4 py-2 text-sm font-semibold text-white hover:opacity-90">
        <Printer className="size-4" /> Print or save as PDF
      </button>
    </div>
  );
}
