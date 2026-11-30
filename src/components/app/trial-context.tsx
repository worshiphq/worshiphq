"use client";

import { createContext, useContext, useEffect, useState, useSyncExternalStore } from "react";
import { usePathname } from "next/navigation";
import Link from "@/components/ui/app-link";
import { X, Sparkles, Hourglass, Crown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FEATURE_LABELS, getRouteFeature } from "@/lib/plan-gate";

type TrialAccess = {
  /** The plan being trialled, or null when no trial is running. */
  plan: string | null;
  /** Feature keys the church can use ONLY because of the trial. */
  features: string[];
  /** When the trial started and ends (ISO), and the days left. */
  startedAt: string | null;
  endsAt: string | null;
  daysLeft: number;
  /** Days left of a Free church's free Communications (SMS) trial, or null when none is running. */
  commsDaysLeft?: number | null;
  /** The plan the church pays for and its renewal. Only filled for the Main Admin and Admins. */
  billing?: { plan: string; status: string; renewsAt: string | null; autoRenew: boolean; cancelAtPeriodEnd: boolean } | null;
  /** The plan step-up promotion: the plan the church uses for now, the one it pays for, and what that adds. */
  promo?: { plan: string; paid: string; features: string[]; endsAt: string | null } | null;
};

const NONE: TrialAccess = { plan: null, features: [], startedAt: null, endsAt: null, daysLeft: 0, commsDaysLeft: null, billing: null };
const Ctx = createContext<TrialAccess>(NONE);

export function TrialProvider({ value, children }: { value: TrialAccess; children: React.ReactNode }) {
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const useTrial = () => useContext(Ctx);

/** The plan feature a page URL belongs to: the longest matching route, so /app/giving/statements counts as Giving. */
function featureForPath(pathname: string): string | null {
  const parts = pathname.split("/").filter(Boolean);
  for (let n = parts.length; n >= 2; n--) {
    const f = getRouteFeature(`/${parts.slice(0, n).join("/")}`);
    if (f) return f;
  }
  return null;
}

/** Whether a nav link or page is only available because of the trial. */
export function useIsTrialOnly(href: string): boolean {
  const t = useTrial();
  const f = getRouteFeature(href);
  // Communications during a Free church's free SMS trial.
  if (f === "sms" && t.commsDaysLeft != null) return true;
  if (!t.plan) return false;
  return !!f && t.features.includes(f);
}

/** Whether a nav link or page is available only because of the plan step-up promotion (and not a trial). */
export function useIsPromoOnly(href: string): boolean {
  const t = useTrial();
  const trial = useIsTrialOnly(href);
  const f = getRouteFeature(href);
  return !trial && !!f && !!t.promo?.features.includes(f);
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

const daysText = (n: number) => (n <= 0 ? "ends today" : `${n} day${n === 1 ? "" : "s"} left`);
const shortDate = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
const AMBER = "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-400";
const RED = "border-red-500/40 bg-red-500/10 text-red-600 dark:text-red-400";
const CALM = "border-line bg-surface-2/60 text-ink-muted hover:text-ink";

/**
 * Next to the notification bell, on every screen.
 *  - A running plan trial or free SMS trial: what is on trial and the days left (everyone sees this).
 *  - Otherwise, for the Main Admin and Admins: the plan the church is on and when it renews or ends.
 */
export function TrialCountdown() {
  const t = useTrial();
  const [now] = useState(() => Date.now());
  const b = t.billing;
  let label: string, short: string, title: string, tone: string, icon: "trial" | "plan" = "plan";

  if (t.plan) {
    const left = daysText(t.daysLeft);
    label = `${cap(t.plan)} trial · ${left}`; short = t.daysLeft <= 0 ? "Today" : `${t.daysLeft}d`;
    title = `Your free ${cap(t.plan)} trial: ${left}. Upgrade to keep these features.`;
    tone = t.daysLeft <= 2 ? RED : AMBER; icon = "trial";
  } else if (t.promo) {
    const until = t.promo.endsAt ? shortDate(t.promo.endsAt) : null;
    label = `${cap(t.promo.plan)} · promo${until ? ` to ${until}` : ""}`; short = `${cap(t.promo.plan)} promo`;
    title = `Your church is on ${cap(t.promo.plan)} free${until ? ` until ${until}` : ""} (you pay for ${cap(t.promo.paid)}). Features marked PROMO switch off after that unless you upgrade.`;
    tone = "border-primary/40 bg-primary/10 text-primary"; icon = "plan";
  } else if (t.commsDaysLeft != null) {
    const left = daysText(t.commsDaysLeft);
    label = `${b ? "Free plan · " : ""}SMS trial · ${left}`; short = t.commsDaysLeft <= 0 ? "SMS today" : `SMS ${t.commsDaysLeft}d`;
    title = `Your free Communications (SMS) trial: ${left}. Upgrade to Starter to keep sending texts.`;
    tone = t.commsDaysLeft <= 2 ? RED : AMBER; icon = "trial";
  } else if (b) {
    const name = cap(b.plan);
    if (b.plan === "free") {
      label = "Free plan"; short = "Free"; title = "Your church is on the Free plan. See what each plan adds in Billing."; tone = CALM;
    } else if (b.status === "grace" || !b.renewsAt) {
      label = `${name} plan`; short = name; title = `Your church is on the ${name} plan.`; tone = CALM;
    } else {
      const due = new Date(b.renewsAt).getTime();
      const days = Math.ceil((due - now) / 86_400_000);
      const when = shortDate(b.renewsAt);
      if (days < 0) {
        label = `${name} · payment overdue`; short = "Overdue"; tone = RED;
        title = `Your ${name} plan ended on ${when}. Renew in Billing to keep its features.`;
      } else if (b.cancelAtPeriodEnd) {
        label = `${name} · ends ${when}`; short = `Ends ${when}`; tone = days <= 7 ? AMBER : CALM;
        title = `Your ${name} plan is set to end on ${when}.`;
      } else if (b.autoRenew) {
        label = `${name} · renews ${when}`; short = name; tone = CALM;
        title = `Your ${name} plan renews automatically on ${when}.`;
      } else {
        label = `${name} · due ${when}`; short = days <= 7 ? `Due ${when}` : name; tone = days <= 7 ? AMBER : CALM;
        title = `Your ${name} plan runs to ${when}. Renew in Billing before then, or switch on automatic renewal.`;
      }
    }
  } else return null;

  return (
    <Link
      href="/app/settings?tab=billing"
      title={title}
      className={`inline-flex h-10 items-center gap-1.5 rounded-xl border px-2.5 text-xs font-semibold transition-colors ${tone} hover:opacity-90`}
    >
      {icon === "trial" ? <Hourglass className="size-3.5" aria-hidden /> : <Crown className="size-3.5" aria-hidden />}
      <span className="hidden sm:inline">{label}</span>
      <span className="sm:hidden">{short}</span>
    </Link>
  );
}

/** A small "Trial" label for a page title, shown only on screens the church has because of its trial. */
export function TrialPill() {
  const t = useTrial();
  const pathname = usePathname();
  const f = featureForPath(pathname);
  const comms = f === "sms" && t.commsDaysLeft != null;
  const trial = comms || (!!t.plan && !!f && t.features.includes(f));
  if (!trial && f && t.promo?.features.includes(f)) {
    return (
      <span
        title={`You have this through the ${cap(t.promo.plan)} promotion. It switches off when the promotion ends unless you upgrade.`}
        className="ml-2 inline-flex translate-y-[-2px] items-center rounded-md bg-primary/15 px-2 py-0.5 align-middle text-[11px] font-bold uppercase tracking-wide text-primary"
      >
        Promo
      </span>
    );
  }
  if (!trial) return null;
  return (
    <span
      title={comms ? "You have this through your free SMS trial. It switches off when the trial ends unless you upgrade to Starter." : `You have this through your free ${cap(t.plan ?? "")} trial. It switches off when the trial ends unless you upgrade.`}
      className="ml-2 inline-flex translate-y-[-2px] items-center rounded-md bg-amber-500/15 px-2 py-0.5 align-middle text-[11px] font-bold uppercase tracking-wide text-amber-600 dark:text-amber-400"
    >
      Trial
    </span>
  );
}

const promoListeners = new Set<() => void>();
const promoSubscribe = (fn: () => void) => { promoListeners.add(fn); return () => promoListeners.delete(fn); };

/**
 * Shown once per promotion, the first time a signed-in person opens the app while the plan step-up runs: the plan the
 * church is on for now and what it adds, so they know which parts are marked PROMO. Remembered in this browser.
 */
export function PromoWelcome() {
  const t = useTrial();
  const p = t.promo;
  const key = p ? `whq_promo_seen_${p.plan}_${p.endsAt ?? ""}` : null;
  // Read from this browser's storage; the server (and a private window) count it as seen, so it never flashes.
  const seen = useSyncExternalStore(
    promoSubscribe,
    () => { try { return !key || !!localStorage.getItem(key); } catch { return true; } },
    () => true,
  );

  if (seen || !p || p.features.length === 0 || t.plan) return null;
  const close = () => { try { if (key) localStorage.setItem(key, "1"); } catch { /* ignore */ } promoListeners.forEach((l) => l()); };
  const names = [...new Set(p.features.map((f) => FEATURE_LABELS[f] ?? f))];
  const until = p.endsAt ? new Date(p.endsAt).toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "UTC" }) : null;

  return (
    <div className="fixed inset-0 z-[70] grid place-items-center bg-black/50 p-4" role="dialog" aria-modal="true" aria-label="Your church has been upgraded">
      <div className="max-h-[85dvh] w-full max-w-md overflow-y-auto rounded-2xl border border-line bg-surface p-6 shadow-2xl">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2 font-display text-lg font-bold"><Sparkles className="size-5 text-primary" /> You&apos;re on {cap(p.plan)}{until ? ` until ${until}` : ""}</div>
          <button onClick={close} aria-label="Close" className="rounded-lg p-1 text-ink-muted hover:bg-surface-2"><X className="size-5" /></button>
        </div>
        <p className="mt-2 text-sm text-ink-muted">
          As a gift from WorshipHQ, your church uses {cap(p.plan)} free{until ? ` until ${until}` : ""}. You keep paying for {cap(p.paid)} as normal. These are marked <b className="text-primary">PROMO</b> in the menu, so you can tell what the promotion added:
        </p>
        <ul className="mt-3 grid max-h-56 gap-1 overflow-y-auto text-sm sm:grid-cols-2">
          {names.map((n) => <li key={n} className="flex items-center gap-2"><span className="size-1.5 shrink-0 rounded-full bg-primary" />{n}</li>)}
        </ul>
        <p className="mt-3 text-xs text-ink-faint">When it ends your church goes back to {cap(p.paid)}. Nothing you add is deleted, and upgrading keeps these features on.</p>
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <Link href="/app/settings?tab=billing" onClick={close} className="inline-flex h-10 items-center rounded-xl border border-line px-4 text-sm font-medium hover:bg-surface-2">See plans</Link>
          <Button onClick={close}>Got it</Button>
        </div>
      </div>
    </div>
  );
}

/**
 * Shown once when a trial has started, the first time a signed-in person opens the app: what the trial switched on, so
 * they know which parts are on trial. Remembered per trial in this browser.
 */
export function TrialWelcome() {
  const t = useTrial();
  const [open, setOpen] = useState(false);
  const key = t.startedAt ? `whq_trial_seen_${t.startedAt}` : null;

  useEffect(() => {
    if (!key || !t.plan || t.features.length === 0) return;
    try { if (!localStorage.getItem(key)) setOpen(true); } catch { /* private window: just skip it */ }
  }, [key, t.plan, t.features.length]);

  if (!open || !t.plan) return null;
  const close = () => { try { if (key) localStorage.setItem(key, "1"); } catch { /* ignore */ } setOpen(false); };
  const names = [...new Set(t.features.map((f) => FEATURE_LABELS[f] ?? f))];

  return (
    <div className="fixed inset-0 z-[70] grid place-items-center bg-black/50 p-4" role="dialog" aria-modal="true" aria-label="Your free trial">
      <div className="max-h-[85dvh] w-full max-w-md overflow-y-auto rounded-2xl border border-line bg-surface p-6 shadow-2xl">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2 font-display text-lg font-bold"><Sparkles className="size-5 text-primary" /> Your {cap(t.plan)} trial is on</div>
          <button onClick={close} aria-label="Close" className="rounded-lg p-1 text-ink-muted hover:bg-surface-2"><X className="size-5" /></button>
        </div>
        <p className="mt-2 text-sm text-ink-muted">
          You have {t.daysLeft} {t.daysLeft === 1 ? "day" : "days"} of {cap(t.plan)}. These are marked <b className="text-amber-600 dark:text-amber-400">TRIAL</b> in the menu, so you can tell what is on trial:
        </p>
        <ul className="mt-3 grid max-h-56 gap-1 overflow-y-auto text-sm sm:grid-cols-2">
          {names.map((n) => <li key={n} className="flex items-center gap-2"><span className="size-1.5 shrink-0 rounded-full bg-amber-500" />{n}</li>)}
        </ul>
        <p className="mt-3 text-xs text-ink-faint">When the trial ends these switch off again. Nothing is deleted, and upgrading brings them straight back.</p>
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <Link href="/app/settings?tab=billing" onClick={close} className="inline-flex h-10 items-center rounded-xl border border-line px-4 text-sm font-medium hover:bg-surface-2">See plans</Link>
          <Button onClick={close}>Got it</Button>
        </div>
      </div>
    </div>
  );
}
