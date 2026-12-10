"use client";

import { SessionRenew } from "@/components/app/session-renew";
import Link from "@/components/ui/app-link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { animate, motion, useMotionValue, useReducedMotion, useTransform, type PanInfo } from "motion/react";
import { X, ShieldCheck, Megaphone, AlertTriangle, CheckCircle2, Lock } from "lucide-react";
import { Sidebar } from "./sidebar";
import { Topbar } from "./topbar";
import { ChurchLogo } from "@/components/app/church-logo";
import { nav, navSection } from "@/config/nav";
import { hasSection, type Session } from "@/lib/permissions";
import { TrialTag } from "@/components/app/trial-tag";
import { routeAllowedByPlan, navItemHidden, type PlanId, type PlanTable } from "@/lib/plan-gate";
import { cn } from "@/lib/utils";
import { themeFromAccent } from "@/lib/color";
import { exitImpersonation } from "@/app/actions/admin";
import { SubmitButton } from "@/components/ui/submit-button";
import type { ActiveAnnouncement } from "@/lib/data/announcements";
import type { AppNotification } from "@/lib/data/notifications";
import type { CSSProperties } from "react";
import { ChurchLabelsProvider, useChurchLabels } from "@/components/app/church-labels";

function NavName({ href, label }: { href: string; label: string }) {
  return <>{useChurchLabels().navLabel(href, label)}</>;
}

function AppShellInner({
  session,
  announcements = [],
  notifications = [],
  churchLogo = null,
  accentColor = null,
  plan = "free",
  planTable,
  children,
}: {
  session: Session;
  announcements?: ActiveAnnouncement[];
  notifications?: AppNotification[];
  churchLogo?: string | null;
  accentColor?: string | null;
  plan?: PlanId;
  planTable?: PlanTable;
  /** The church's own names for menu items (Max). */
  labels?: { nav: Record<string, string>; away: string | null } | null;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const reduce = useReducedMotion();

  // ── Mobile menu drawer ──
  // One position value drives the drawer and its backdrop, so a finger, a flick or a tap all move the same thing
  // and any of them can take over mid-way (grab it while it is still opening).
  const W = 288;
  const x = useMotionValue(-W);
  const backdrop = useTransform(x, [-W, 0], [0, 1]);
  const [shown, setShown] = useState(false);
  const spring = reduce ? { duration: 0 } : { type: "spring" as const, stiffness: 420, damping: 40, mass: 0.8 };
  // Each open or close bumps the counter, so a close that finishes after a newer open never unmounts it.
  const move = useRef(0);
  const openMenu = () => { move.current++; setShown(true); animate(x, 0, spring); };
  const closeMenu = () => { const m = ++move.current; animate(x, -W, { ...spring, onComplete: () => { if (move.current === m) setShown(false); } }); };
  const settle = (velocity: number) => {
    // A flick decides by direction; a slow drag decides by how far it got.
    if (Math.abs(velocity) > 400) return velocity > 0 ? openMenu() : closeMenu();
    return x.get() > -W / 2 ? openMenu() : closeMenu();
  };
  useEffect(() => {
    if (!shown) return;
    const html = document.documentElement;
    const prev = html.style.overflow;
    html.style.overflow = "hidden";
    return () => { html.style.overflow = prev; };
  }, [shown]);

  // Edge swipe: a finger that starts at the left edge pulls the drawer out with it.
  const edge = useRef<{ x0: number; y0: number; t: number; lastX: number; lastT: number; v: number; axis: "x" | "y" | null } | null>(null);
  const onEdgeStart = (e: React.TouchEvent) => {
    if (shown || window.innerWidth >= 1024) return;
    const t = e.touches[0];
    if (t.clientX > 24) return;
    edge.current = { x0: t.clientX, y0: t.clientY, t: e.timeStamp, lastX: t.clientX, lastT: e.timeStamp, v: 0, axis: null };
  };
  const onEdgeMove = (e: React.TouchEvent) => {
    const g = edge.current;
    if (!g) return;
    const t = e.touches[0];
    const dx = t.clientX - g.x0, dy = t.clientY - g.y0;
    if (!g.axis && Math.hypot(dx, dy) > 8) g.axis = Math.abs(dx) > Math.abs(dy) ? "x" : "y";
    if (g.axis === "y") { edge.current = null; return; }
    if (g.axis === "x") {
      if (!shown) setShown(true);
      const dt = e.timeStamp - g.lastT;
      if (dt > 0) g.v = ((t.clientX - g.lastX) / dt) * 1000;
      g.lastX = t.clientX; g.lastT = e.timeStamp;
      x.set(Math.min(0, -W + Math.max(0, dx)));
    }
  };
  const onEdgeEnd = () => {
    const g = edge.current;
    edge.current = null;
    if (g?.axis === "x") settle(g.v);
  };
  // Wait one frame: the drag gesture finishes its own clean-up first, which would cancel a settle started now.
  const onDrawerDragEnd = (_: unknown, info: PanInfo) => { const v = info.velocity.x; requestAnimationFrame(() => settle(v)); };

  // Apply the church's accent as theme CSS variables so the whole dashboard
  // follows their brand colour. Falls back to the default teal in globals.css.
  const themeStyle: CSSProperties = {};
  if (accentColor) {
    const t = themeFromAccent(accentColor);
    Object.assign(themeStyle, {
      "--color-primary": t.primary,
      "--color-primary-bright": t.bright,
      "--color-primary-soft": t.soft,
    });
  }

  return (
    <div className="flex min-h-dvh bg-base" style={themeStyle} onTouchStart={onEdgeStart} onTouchMove={onEdgeMove} onTouchEnd={onEdgeEnd} onTouchCancel={onEdgeEnd}>
      <Sidebar sections={session.sections} exactSections={session.exactSections} churchName={session.churchName} churchLogo={churchLogo} plan={plan} planTable={planTable} />

      {/* Mobile drawer */}
      {shown && (
          <>
            <motion.div
              style={{ opacity: backdrop }}
              className="fixed inset-0 z-50 bg-black/55 ios:bg-black/30 ios:backdrop-blur-[3px] android:bg-black/40 android:backdrop-blur-[2px] lg:hidden"
              onClick={closeMenu}
            />
            <motion.aside
              style={{ x }}
              drag="x"
              dragConstraints={{ left: -W, right: 0 }}
              dragElastic={{ left: 0, right: 0.04 }}
              dragMomentum={false}
              dragDirectionLock
              onDragEnd={onDrawerDragEnd}
              aria-label="Menu"
              className="fixed inset-y-0 left-0 z-50 flex w-72 flex-col border-r border-line bg-surface pb-safe pt-safe shadow-2xl ios:bg-surface/85 ios:backdrop-blur-2xl ios:backdrop-saturate-150 android:bg-surface/92 android:backdrop-blur-xl lg:hidden"
            >
              <div className="flex h-16 items-center justify-between border-b border-line px-4">
                <ChurchLogo logo={churchLogo} name={session.churchName} />
                <button onClick={closeMenu} aria-label="Close menu" className="grid size-9 place-items-center rounded-lg text-ink-muted active:bg-surface-2">
                  <X className="size-5" />
                </button>
              </div>
              <nav className="flex-1 space-y-5 overflow-y-auto overscroll-contain p-3">
                {nav.map((section, i) => {
                  const items = section.items.filter((it) => hasSection(session, navSection(it)) && !navItemHidden(it.href, plan, planTable));
                  if (!items.length) return null;
                  return (
                    <div key={i}>
                      {section.title && (
                        <div className="mb-1.5 px-3 text-[10px] font-semibold uppercase tracking-wider text-ink-faint">
                          {section.title}
                        </div>
                      )}
                      {items.map((item) => {
                        const active = item.href === "/app" ? pathname === "/app" : pathname.startsWith(item.href);
                        const locked = !routeAllowedByPlan(plan, item.href, planTable);
                        return (
                          <Link
                            key={item.href}
                            href={locked ? "/app/settings?tab=billing" : item.href}
                            onClick={closeMenu}
                            className={cn(
                              "flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium",
                              locked
                                ? "text-ink-faint/50"
                                : active ? "border border-primary/30 bg-primary/10 text-ink" : "text-ink-muted",
                            )}
                          >
                            <item.icon className={cn("size-5", active && !locked && "text-primary-bright", locked && "opacity-40")} />
                            <span className={cn(locked && "opacity-40")}><NavName href={item.href} label={item.label} /></span>
                            {locked && <Lock className="ml-auto size-3 text-ink-faint/60" />}
                            {!locked && <TrialTag href={item.href} />}
                          </Link>
                        );
                      })}
                    </div>
                  );
                })}
              </nav>
            </motion.aside>
          </>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <Topbar session={session} notifications={notifications} onMenu={openMenu} />
        {session.impersonating && <ImpersonationBanner churchName={session.churchName} />}
        {!session.isDemo && <SessionRenew />}
        {session.isDemo && <DemoBanner />}
        {announcements.map((a) => (
          <AnnouncementBanner key={a.id} announcement={a} />
        ))}
        <main id="main-content" tabIndex={-1} className="flex-1 overflow-x-hidden outline-none">
          <motion.div
            key={pathname}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.12, ease: "easeOut" }}
            className="mx-auto max-w-7xl px-4 py-6 sm:px-6 sm:py-8"
          >
            {children}
          </motion.div>
        </main>
      </div>
    </div>
  );
}

function DemoBanner() {
  return (
    <div className="flex flex-wrap items-center justify-center gap-x-2 gap-y-1 border-b border-gold/30 bg-gold-soft px-4 py-2 text-center text-xs text-gold">
      <span className="font-medium">You&rsquo;re exploring the read-only demo.</span>
      <Link href="/sign-up" className="font-semibold underline underline-offset-2">
        Create your free church account →
      </Link>
    </div>
  );
}

function ImpersonationBanner({ churchName }: { churchName: string }) {
  return (
    <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 border-b border-teal-500/30 bg-teal-500/10 px-4 py-2 text-center text-xs text-teal-700">
      <span className="flex items-center gap-1.5 font-medium">
        <ShieldCheck className="size-3.5" />
        Support mode - viewing {churchName}. The church cannot see you.
      </span>
      <form action={exitImpersonation}>
        <SubmitButton
          variant="ghost"
          size="sm"
          overlay
          pendingLabel="Returning…"
          className="h-auto bg-transparent px-0 py-0 font-semibold text-teal-700 underline underline-offset-2 shadow-none hover:bg-transparent"
        >
          Return to admin →
        </SubmitButton>
      </form>
    </div>
  );
}

const ANNOUNCEMENT_STYLES: Record<string, { wrap: string; icon: typeof Megaphone }> = {
  info: { wrap: "border-sky-500/30 bg-sky-500/10 text-sky-700", icon: Megaphone },
  warning: { wrap: "border-amber-500/30 bg-amber-500/10 text-amber-700", icon: AlertTriangle },
  success: { wrap: "border-emerald-500/30 bg-emerald-500/10 text-emerald-700", icon: CheckCircle2 },
};

function AnnouncementBanner({ announcement }: { announcement: ActiveAnnouncement }) {
  const style = ANNOUNCEMENT_STYLES[announcement.level] ?? ANNOUNCEMENT_STYLES.info;
  const Icon = style.icon;
  return (
    <div className={cn("flex flex-wrap items-center justify-center gap-x-2 gap-y-1 border-b px-4 py-2 text-center text-xs", style.wrap)}>
      <Icon className="size-3.5 shrink-0" />
      <span className="font-semibold">{announcement.title}</span>
      <span className="opacity-90">{announcement.body}</span>
    </div>
  );
}

/** The app frame, with the church's own names for menu items available to every screen inside it. */
export function AppShell(props: Parameters<typeof AppShellInner>[0]) {
  return (
    <ChurchLabelsProvider value={props.labels ?? null}>
      <AppShellInner {...props} />
    </ChurchLabelsProvider>
  );
}
