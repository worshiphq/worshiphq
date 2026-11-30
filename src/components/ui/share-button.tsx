"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Share2, Copy, Check, Send } from "lucide-react";
import { cn } from "@/lib/utils";

const noop = () => () => {};

/** WhatsApp's own mark, drawn small so it reads at icon size. */
function WhatsAppIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="currentColor" aria-hidden>
      <path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2Zm0 18.2a8.2 8.2 0 0 1-4.2-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2Zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8-.2-.1-.4-.1-.6.1l-.8 1c-.1.2-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.3-.4.2-.4.7-1.4.1-.2 0-.3 0-.4l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2 5.2 5.2 0 0 0 1.1 2.8 11.9 11.9 0 0 0 4.6 4c1.7.7 2.3.8 3.2.6a2.7 2.7 0 0 0 1.8-1.3 2.2 2.2 0 0 0 .2-1.3c-.1-.1-.2-.2-.4-.3Z" />
    </svg>
  );
}

/**
 * Share some text from the browser: the phone's own share sheet when there is one (it lists every app the person
 * has), and WhatsApp, Telegram, Facebook (only with a link) and Copy everywhere. Nothing is sent through WorshipHQ.
 */
export function ShareButton({ title, text, url, className, label = "Share" }: { title: string; text: string; url?: string; className?: string; label?: string }) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  // Whether the phone has its own share sheet. Read on the client only, so the server and first paint agree.
  const native = useSyncExternalStore(noop, () => typeof navigator.share === "function", () => false);
  const box = useRef<HTMLDivElement>(null);
  const full = url ? `${text}\n\n${url}` : text;

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);

  const shareNative = async () => {
    try { await navigator.share({ title, text, ...(url ? { url } : {}) }); setOpen(false); } catch { /* closed by the person */ }
  };
  const copy = async () => {
    try { await navigator.clipboard.writeText(full); } catch {
      const t = document.createElement("textarea"); t.value = full; document.body.appendChild(t); t.select(); document.execCommand("copy"); t.remove();
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };
  const link = "flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm text-ink hover:bg-surface-2";

  return (
    <div ref={box} className={cn("relative inline-block", className)}>
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open}
        className="inline-flex items-center gap-1.5 rounded-lg border border-line px-2.5 py-1 text-xs font-medium text-ink-muted hover:bg-surface-2 hover:text-ink">
        <Share2 className="size-3.5" /> {label}
      </button>
      {open && (
        <div className="absolute right-0 z-30 mt-1.5 w-52 rounded-xl border border-line bg-surface p-1.5 shadow-lg">
          {native && <button type="button" onClick={shareNative} className={link}><Share2 className="size-4 text-primary" /> Share to an app…</button>}
          <a className={link} target="_blank" rel="noopener noreferrer" href={`https://wa.me/?text=${encodeURIComponent(full)}`} onClick={() => setOpen(false)}>
            <WhatsAppIcon className="size-4 text-[#25D366]" /> WhatsApp
          </a>
          <a className={link} target="_blank" rel="noopener noreferrer" onClick={() => setOpen(false)}
            href={url ? `https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(text)}` : `https://t.me/share/url?url=${encodeURIComponent(" ")}&text=${encodeURIComponent(full)}`}>
            <Send className="size-4 text-[#229ED9]" /> Telegram
          </a>
          {url && (
            <a className={link} target="_blank" rel="noopener noreferrer" href={`https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(url)}`} onClick={() => setOpen(false)}>
              <span className="grid size-4 place-items-center rounded-sm bg-[#1877F2] text-[10px] font-bold text-white">f</span> Facebook
            </a>
          )}
          <button type="button" onClick={copy} className={link}>
            {copied ? <Check className="size-4 text-success" /> : <Copy className="size-4 text-ink-muted" />} {copied ? "Copied" : "Copy the text"}
          </button>
          {!url && <p className="px-3 pb-1 pt-1.5 text-[11px] leading-snug text-ink-faint">For Facebook, copy the text and paste it into a post.</p>}
        </div>
      )}
    </div>
  );
}
