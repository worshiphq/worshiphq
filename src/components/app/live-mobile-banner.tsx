import { DismissibleNotice } from "@/components/app/dismissible-notice";
import { LivePromoScreen } from "@/components/app/live-promo-screen";

/**
 * The WorshipHQ Live panel for phones and tablets (the side panel only fits large screens): under the tips on the
 * dashboard, with the animated promo. Closable. Hidden on large screens, which have the side panel.
 */
export function LiveMobileBanner({ ad }: { ad: { title: string; text: string; button: string; link: string } }) {
  const external = /^https:\/\//.test(ad.link);
  return (
    <DismissibleNotice id="live-mobile-banner" className="xl:hidden">
      <div className="flex items-stretch overflow-hidden rounded-2xl border border-line bg-surface pr-8 shadow-sm">
        <div className="w-[42%] max-w-56 shrink-0"><LivePromoScreen compact /></div>
        <div className="flex min-w-0 flex-1 flex-col justify-center gap-1.5 p-3.5">
          <p className="font-display text-sm font-bold text-ink">{ad.title}</p>
          {ad.text && <p className="line-clamp-3 text-xs leading-relaxed text-ink-muted">{ad.text}</p>}
          <a href={ad.link} {...(external ? { target: "_blank", rel: "noopener" } : {})} className="mt-1 w-fit rounded-lg bg-primary px-3 py-1.5 text-xs font-bold text-white hover:opacity-90">
            {ad.button}
          </a>
        </div>
      </div>
    </DismissibleNotice>
  );
}
