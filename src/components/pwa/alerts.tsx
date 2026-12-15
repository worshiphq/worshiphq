"use client";

// Phone and computer alerts: the one place that asks the browser, remembers this device and explains what is in the way.

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { Bell, BellRing, Loader2, MoreVertical, PlusSquare, Share } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { turnOffAlertsHere, turnOnAlerts } from "@/app/actions/push";

/**
 * on: this device gets alerts. ask: it can, once the person says yes. blocked: they said no in the browser.
 * install: an iPhone or iPad, where alerts only work from the Home Screen. none: this browser has no alerts.
 */
export type AlertState = "loading" | "on" | "ask" | "blocked" | "install" | "none";

interface Alerts { state: AlertState; busy: boolean; error: string | null; turnOn: () => Promise<boolean>; turnOff: () => Promise<void> }
const Ctx = createContext<Alerts>({ state: "none", busy: false, error: null, turnOn: async () => false, turnOff: async () => {} });
export const useAlerts = () => useContext(Ctx);

const OFF_KEY = "whq-alerts-off"; // they switched alerts off on this device: do not switch them on again by ourselves
const SYNC_KEY = "whq-alerts-synced";
const LATER_KEY = "whq-alerts-ask-after";

const read = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
const write = (k: string, v: string | null) => { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch { /* private window */ } };

export const isApple = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.userAgent.includes("Mac") && navigator.maxTouchPoints > 1);
const isInstalled = () => window.matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;
const canPush = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

const bytes = (key: string) => Uint8Array.from(atob(key.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(key.length / 4) * 4, "=")), (c) => c.charCodeAt(0));
const sameKey = (a: ArrayBuffer | null | undefined, b: Uint8Array) => !!a && a.byteLength === b.length && new Uint8Array(a).every((x, i) => x === b[i]);
const within = <T,>(p: Promise<T>, ms: number) => Promise.race([p, new Promise<never>((_, no) => setTimeout(() => no(new Error("slow")), ms))]);

/** Get this browser's push address, making a new one when it has none (or has one made with an old key). */
async function subscribe(publicKey: string): Promise<PushSubscription> {
  await navigator.serviceWorker.register("/sw.js");
  const reg = await within(navigator.serviceWorker.ready, 15_000);
  const key = bytes(publicKey);
  const now = await reg.pushManager.getSubscription();
  if (now && sameKey(now.options.applicationServerKey, key)) return now;
  if (now) await now.unsubscribe();
  return within(reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }), 30_000);
}

export function AlertsProvider({ publicKey, userId, known, children }: { publicKey: string | null; userId: string; /** This browser is already saved (signing out forgets it). */ known: boolean; children: React.ReactNode }) {
  const [state, setState] = useState<AlertState>("loading");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = useCallback(async () => {
    const sub = await subscribe(publicKey!);
    const r = await turnOnAlerts(JSON.parse(JSON.stringify(sub)));
    if (!r.ok) throw new Error(r.error);
    try { sessionStorage.setItem(SYNC_KEY, userId); } catch { /* private window */ }
  }, [publicKey, userId]);

  useEffect(() => {
    if (!publicKey) { setState("none"); return; }
    if (!canPush()) { setState(isApple() && !isInstalled() ? "install" : "none"); return; }
    const look = () => setState(Notification.permission === "denied" ? "blocked" : Notification.permission === "granted" && read(OFF_KEY) !== "1" ? "on" : "ask");
    look();
    // Already allowed: make sure this person's account knows this device. Once per visit, quietly.
    let synced: string | null = null;
    try { synced = sessionStorage.getItem(SYNC_KEY); } catch { /* private window */ }
    if (Notification.permission === "granted" && read(OFF_KEY) !== "1" && (!known || synced !== userId)) save().catch(() => setState("ask"));
    // They may change the browser's own setting and come back.
    const back = () => { if (document.visibilityState === "visible") look(); };
    document.addEventListener("visibilitychange", back);
    return () => document.removeEventListener("visibilitychange", back);
  }, [publicKey, userId, known, save]);

  const turnOn = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      // Asked straight from the tap: Safari refuses a question that comes later.
      const p = await Notification.requestPermission();
      if (p !== "granted") { setState(p === "denied" ? "blocked" : "ask"); return false; }
      await save();
      write(OFF_KEY, null);
      setState("on");
      return true;
    } catch (e) {
      const brave = "brave" in navigator;
      setError(brave ? "Brave blocks alerts until you turn on “Use Google services for push messaging” in its Privacy settings." : e instanceof Error && e.message !== "slow" && e.message.length < 120 && !/push|abort|regist/i.test(e.message) ? e.message : "Alerts could not be turned on. Check your connection and try again.");
      return false;
    } finally { setBusy(false); }
  }, [save]);

  const turnOff = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      write(OFF_KEY, "1");
      await turnOffAlertsHere();
      const reg = await navigator.serviceWorker.getRegistration();
      await (await reg?.pushManager.getSubscription())?.unsubscribe();
      try { sessionStorage.removeItem(SYNC_KEY); } catch { /* private window */ }
      setState("ask");
    } catch {
      setError("That did not save. Check your connection and try again.");
    } finally { setBusy(false); }
  }, []);

  const value = useMemo(() => ({ state, busy, error, turnOn, turnOff }), [state, busy, error, turnOn, turnOff]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** iPhone and iPad: Apple only allows alerts from an app on the Home Screen. */
export function HomeScreenSteps() {
  return (
    <ol className="space-y-2 text-sm text-ink-muted">
      <li className="flex items-start gap-2"><Share className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden /><span>Open WorshipHQ in <b className="text-ink">Safari</b> and tap the <b className="text-ink">Share</b> button.</span></li>
      <li className="flex items-start gap-2"><PlusSquare className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden /><span>Choose <b className="text-ink">Add to Home Screen</b>, then <b className="text-ink">Add</b>.</span></li>
      <li className="flex items-start gap-2"><Bell className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden /><span>Open WorshipHQ from its new icon and tap <b className="text-ink">Allow alerts</b>.</span></li>
    </ol>
  );
}

/** They once said No: only they can undo it, in the browser or phone settings. */
export function UnblockSteps() {
  const [apple, setApple] = useState(false);
  useEffect(() => setApple(isApple()), []);
  return apple
    ? <p className="text-sm text-ink-muted">Alerts are switched off for WorshipHQ on this device. Open <b className="text-ink">Settings</b>, then <b className="text-ink">Notifications</b>, then <b className="text-ink">WorshipHQ</b>, and turn on <b className="text-ink">Allow Notifications</b>.</p>
    : <p className="text-sm text-ink-muted">This browser is blocking alerts from WorshipHQ. Tap the icon beside the web address (or <MoreVertical className="inline size-3.5" aria-label="the menu" /> then Settings), open <b className="text-ink">Notifications</b> or <b className="text-ink">Site settings</b>, choose <b className="text-ink">Allow</b>, then reload this page.</p>;
}

/**
 * The pop-up that asks, until the person decides. "Later" brings it back the next day. It waits its turn: never on top
 * of another window, and never while somebody is typing.
 */
export function AlertsPrompt() {
  const { state, busy, error, turnOn } = useAlerts();
  const [open, setOpen] = useState(false);
  const wanted = state === "ask" || state === "install";

  useEffect(() => {
    if (!wanted) return;
    if (read(OFF_KEY) === "1" || Date.now() < Number(read(LATER_KEY) ?? 0)) return;
    let clear = 0; // the screen must be free twice in a row, so the first-visit tips go first
    const timer = setInterval(() => {
      if (document.visibilityState !== "visible" || document.querySelector('[role="dialog"], [aria-modal="true"], [data-tour-open]')) { clear = 0; return; }
      if (document.activeElement?.matches("input, textarea, select, [contenteditable=true]")) return;
      if (++clear < 2) return;
      clearInterval(timer);
      setOpen(true);
    }, 2500);
    return () => clearInterval(timer);
  }, [wanted]);

  const later = useCallback(() => {
    write(LATER_KEY, String(Date.now() + 20 * 3_600_000)); // 20 hours, so the same time tomorrow counts as the next day
    setOpen(false);
  }, []);
  const allow = async () => { if (await turnOn()) setOpen(false); };

  return (
    <Modal open={open && state !== "on" && state !== "none"} onClose={busy ? () => {} : later} title="Know the moment something happens">
      <div className="space-y-5">
        <div className="flex items-start gap-3">
          <span className="grid size-12 shrink-0 place-items-center rounded-2xl bg-primary text-white"><BellRing className="size-6" aria-hidden /></span>
          <p className="text-sm text-ink-muted">Get an alert on this device when someone registers, visits, gives online or asks for prayer, even when WorshipHQ is closed. It is free and uses no SMS.</p>
        </div>
        {state === "install" && <div className="rounded-xl bg-surface-2 p-4"><p className="mb-3 text-sm font-medium text-ink">On an iPhone or iPad, add WorshipHQ to your Home Screen first.</p><HomeScreenSteps /></div>}
        {state === "blocked" && <div className="rounded-xl bg-surface-2 p-4"><UnblockSteps /></div>}
        {state === "ask" && <p className="text-sm text-ink">Choose <b>Allow alerts</b>, then choose <b>Allow</b> when your phone or browser asks.</p>}
        {error && <p role="alert" className="text-sm text-danger">{error}</p>}
        <div className="flex flex-col gap-2">
          {state === "ask" && <Button type="button" size="lg" className="w-full" onClick={allow} disabled={busy}>{busy ? <><Loader2 className="size-4 animate-spin" /> Turning on alerts…</> : <><Bell className="size-4" /> Allow alerts</>}</Button>}
          <Button type="button" variant="secondary" className="w-full" onClick={later} disabled={busy}>{state === "ask" ? "Later" : "Close"}</Button>
        </div>
      </div>
    </Modal>
  );
}
