import { SiteNav } from "@/components/marketing/site-nav";
import { SiteFooter } from "@/components/marketing/site-footer";
import { getPlatformConfig } from "@/lib/data/platform-config";
import { SiteAnalytics } from "@/components/marketing/site-analytics";
import { ChristmasBar } from "@/components/marketing/christmas-live";
import { LiveAdPanel } from "@/components/app/live-ad-panel";
import { getLiveAd, liveAdRunning } from "@/lib/live-ad";
import { isChristmasSeason } from "@/lib/promotions";

export default async function MarketingLayout({ children }: { children: React.ReactNode }) {
  const live = (await getPlatformConfig()).promotions.launch.on;
  // WorshipHQ Live on the website once it is launched: a bar on every page (Christmas-dressed in season) and the panel.
  const ad = live ? await getLiveAd().catch(() => null) : null;
  return (
    <div className="relative min-h-dvh bg-base">
      <SiteNav live={live} banner={live ? <ChristmasBar christmas={isChristmasSeason()} /> : undefined} />
      <main id="main-content" tabIndex={-1} className="outline-none">{children}</main>
      <SiteFooter live={live} />
      <SiteAnalytics />
      {ad && liveAdRunning(ad) && <LiveAdPanel site ad={{ title: ad.title, text: ad.text, button: ad.button, link: ad.link, videos: ad.videos }} />}
    </div>
  );
}
