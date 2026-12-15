import { planHasFeature } from "@/lib/plan-gate";
import { countryFromName } from "@/lib/countries";
import { PhoneDefaults } from "@/components/ui/phone-input";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { requireSession } from "@/lib/auth";
import { db } from "@/lib/db";
import { getChurchChrome } from "@/lib/church-chrome";
import { ChurchClosingScreen } from "@/components/app/delete-church";
import { AppShell } from "@/components/app/app-shell";
import { getPlatformConfig } from "@/lib/data/platform-config";
import { TourProvider } from "@/components/app/tour";
import { AmountPrivacy } from "@/components/app/amount-privacy";
import { RecycleBinProvider } from "@/components/app/recycle-bin-provider";
import { binCutoff } from "@/lib/recycle-bin";
import { getActiveAnnouncements } from "@/lib/data/announcements";
import { getRecentNotifications } from "@/lib/data/notifications";
import { getChurchPlan, getChurchSub } from "@/lib/plan-gate-server";
import { commsTrialOf, paidPlan } from "@/lib/plan-gate";
import { BillingBanner } from "@/components/app/billing-banner";
import { TrialBanner } from "@/components/app/trial-banner";
import { ChristmasBanner } from "@/components/app/christmas-banner";
import { LiveFreeNotice } from "@/components/app/live-free-notice";
import { withStepUp, windowEnd } from "@/lib/promotions";
import { trialFeatureSplit, type TrialStep } from "@/lib/trial-settings";
import { LiveAdPanel } from "@/components/app/live-ad-panel";
import { getLiveAd, liveAdRunning } from "@/lib/live-ad";
import { OverLimitBanner } from "@/components/app/over-limit-banner";
import { TrialProvider, TrialWelcome, PromoWelcome } from "@/components/app/trial-context";
import { getTrialAccess } from "@/lib/trials";
import { NavProgress } from "@/components/app/nav-progress";
import { AlertsPrompt, AlertsProvider } from "@/components/pwa/alerts";
import { pushPublicKey } from "@/lib/notify/push";
import { thisDeviceId } from "@/lib/notify/push-device";
import { UsageBeacon } from "@/components/app/usage-beacon";

export const metadata: Metadata = {
  title: "Dashboard",
};

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const session = await requireSession();

  // Real users must have verified at least one channel (phone or email) before
  // using the app. Teammates invited by SMS still get gated to phone verify.
  if (!session.isDemo && !session.impersonating && !session.phoneVerified && !session.emailVerified) {
    redirect("/verify-phone");
  }

  const [announcements, church, notifications, plan, platformConfig, binCount, trialAccess, subRow] = await Promise.all([
    getActiveAnnouncements(),
    getChurchChrome(session.churchId),
    getRecentNotifications(session.churchId),
    getChurchPlan(session.churchId),
    getPlatformConfig(),
    // Admins see the whole bin; anyone else only the items from sections they manage.
    !session.canDelete ? Promise.resolve(0)
      : session.role === "Owner" || session.role === "Admin" ? countRecycleBin(session.churchId)
      : import("@/app/actions/recycle-bin").then((m) => m.getRecycleBinCount()),
    session.isDemo || session.impersonating ? Promise.resolve(null) : getTrialAccess(session.churchId),
    getChurchSub(session.churchId),
  ]);

  // During a free month of Communications (switched on by SuperAdmin), a Free church's sidebar shows SMS as open.
  const comms = commsTrialOf(subRow, platformConfig.trials.comms.enabled);
  const trialOn = plan === "free" && comms.active;
  // The plan badge beside the bell: only the Main Admin and Admins see the plan and its renewal.
  const showPlan = !session.isDemo && (session.role === "Owner" || session.role === "Admin");
  const billing = showPlan
    ? {
      plan: paidPlan(subRow),
      status: subRow?.status ?? "active",
      renewsAt: subRow?.renewsAt?.toISOString() ?? null,
      autoRenew: !!subRow?.autoRenew,
      cancelAtPeriodEnd: !!subRow?.cancelAtPeriodEnd,
    }
    : null;
  // December step-up: the plan the church uses for the promotion, and what it adds, so those can be marked PROMO.
  const paidNow = paidPlan(subRow);
  const lifted = withStepUp(paidNow, platformConfig.promotions, new Date(), subRow ?? null);
  const promo = !session.isDemo && lifted !== paidNow
    ? {
      plan: lifted,
      paid: paidNow,
      features: trialFeatureSplit(platformConfig.planTable, paidNow, lifted as TrialStep, []).usable,
      endsAt: windowEnd(platformConfig.promotions.stepUp)?.toISOString() ?? null,
    }
    : null;
  const planTable = trialOn
    ? { ...platformConfig.planTable, free: { ...platformConfig.planTable.free, features: [...platformConfig.planTable.free.features, "sms"] } }
    : platformConfig.planTable;

  // The Main Admin asked to delete the church: closed for everyone, and the Main Admin can restore it until it is deleted.
  if (church?.deletionRequestedAt && !session.impersonating) {
    return <ChurchClosingScreen churchName={session.churchName} deleteAfter={church.deleteAfter?.toISOString() ?? null} isOwner={session.role === "Owner"} />;
  }
  // Suspended churches are locked out - but SuperAdmin support can still enter.
  if (church?.suspended && !session.impersonating) {
    return (
      <div className="grid min-h-dvh place-items-center bg-base px-4">
        <div className="max-w-md rounded-2xl border border-line bg-surface p-8 text-center">
          <h1 className="font-display text-xl font-bold text-ink">Account suspended</h1>
          <p className="mt-2 text-sm text-ink-muted">
            Your church account is temporarily suspended. Please contact WorshipHQ support to restore access.
          </p>
        </div>
      </div>
    );
  }
  // Max: the church's own names for menu items and for "away". Display only, read from a 60-second cache.
  const labels = planHasFeature(plan, "custom-labels", planTable) ? await (await import("@/lib/church-labels")).getChurchLabels(session.churchId) : null;
  // A running trial: the sidebar must not unlock what the trial holds back, and what the trial adds is marked as trial.
  const heldBack = new Set(trialAccess?.withheld ?? []);
  // Ministries (Max) only appear for a church SuperAdmin has approved: otherwise the menu item and route stay locked.
  if (!church?.ministriesEnabled) heldBack.add("ministries");
  const tablePlan = heldBack.size ? { ...planTable, [plan]: { ...planTable[plan], features: planTable[plan].features.filter((f) => !heldBack.has(f)) } } : planTable;
  return (
    <TrialProvider value={{ plan: trialAccess?.plan ?? null, features: trialAccess?.usable ?? [], startedAt: trialAccess?.startedAt ?? null, endsAt: trialAccess?.endsAt ?? null, daysLeft: trialAccess?.daysLeft ?? 0, commsDaysLeft: trialOn ? comms.daysLeft : null, billing, promo }}>
    <AlertsProvider publicKey={session.isDemo || session.impersonating ? null : pushPublicKey()} userId={session.userId} known={!!(await thisDeviceId())}>
    <TrialWelcome />
    <PromoWelcome />
    <AppShell
      session={session}
      announcements={announcements}
      notifications={notifications}
      churchLogo={church?.logoUrl ?? null}
      accentColor={church?.accentColor ?? null}
      plan={plan}
      planTable={tablePlan}
      labels={labels}
    >
      <NavProgress />
      {/* SuperAdmin › Usage: which parts this person used today (not support sessions or the demo). */}
      {!session.isDemo && !session.impersonating && <UsageBeacon userId={session.userId} />}
      <RecycleBinProvider canManage={session.canDelete} initialCount={binCount}>
        <TourProvider>
          <PhoneDefaults country={countryFromName(church?.country)}>
            <AmountPrivacy enabled={church?.hideAmounts ?? false}>
              {/* December gift (SuperAdmin promotions): everyone in the church sees it once, and can close it. */}
              {!session.isDemo && <ChristmasBanner paid={paidPlan(subRow)} promotions={platformConfig.promotions} canBuy={session.role === "Owner"} sub={subRow ?? null} />}
              {!session.isDemo && <LiveFreeNotice paid={paidPlan(subRow)} promotions={platformConfig.promotions} />}
              {/* Only the Main Admin can renew, so only they are nagged. */}
              {session.role === "Owner" && !session.isDemo && !session.impersonating && <BillingBanner churchId={session.churchId} />}
              {session.role === "Owner" && !session.isDemo && !session.impersonating && <TrialBanner churchId={session.churchId} />}
              {/* Locked members affect everyone who runs the church day to day, so admins see it too. */}
              {(session.role === "Owner" || session.role === "Admin") && !session.isDemo && !session.impersonating && <OverLimitBanner churchId={session.churchId} />}
              <AlertsPrompt />
              {children}
              {/* WorshipHQ Live videos, bottom right on large screens (SuperAdmin › Live panel). */}
              {!session.isDemo && platformConfig.promotions.launch.on && await getLiveAd().then((ad) => liveAdRunning(ad) && <LiveAdPanel ad={{ title: ad.title, text: ad.text, button: ad.button, link: ad.link, videos: ad.videos }} />).catch(() => null)}
            </AmountPrivacy>
          </PhoneDefaults>
        </TourProvider>
      </RecycleBinProvider>
    </AppShell>
    </AlertsProvider>
    </TrialProvider>
  );
}

/** Items still in the recycle bin (not yet past their 7 days). */
async function countRecycleBin(churchId: string): Promise<number> {
  const cutoff = binCutoff();
  const [items, rosters] = await Promise.all([
    db.deletedItem.count({ where: { churchId, deletedAt: { gte: cutoff } } }),
    db.volunteerRoster.count({ where: { churchId, deletedAt: { gte: cutoff } } }),
  ]);
  return items + rosters;
}
