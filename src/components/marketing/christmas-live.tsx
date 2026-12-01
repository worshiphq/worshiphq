import Image from "next/image";
import Link from "next/link";
import { Download, MonitorPlay } from "lucide-react";
import { LivePromoScreen } from "@/components/app/live-promo-screen";

/**
 * The website's Christmas touch while WorshipHQ Live is launched: a slim bar at the top of every page, and a section on
 * the homepage with a real Christmas photo and real slides from the app. Out of season the same pieces read as a plain
 * WorshipHQ Live announcement. No dates, no prices: WorshipHQ Live is simply free.
 */
export function ChristmasBar({ christmas }: { christmas: boolean }) {
  return (
    <div className="relative isolate overflow-hidden bg-evergreen-deep text-parchment">
      {christmas && (
        <Image src="/marketing/christmas/tree.webp" alt="" fill priority sizes="100vw" className="-z-10 object-cover opacity-35" />
      )}
      <div className="mx-auto flex max-w-6xl items-center justify-center gap-x-3 px-4 py-2 text-center text-xs sm:py-2.5 sm:text-sm">
        {christmas && <span className="hidden font-semibold text-amber-200 sm:inline">Merry Christmas from WorshipHQ.</span>}
        <span className="hidden sm:inline">WorshipHQ Live, our church presentation software, is here and free for every church.</span>
        {/* Phones: one short line, so the pinned menu stays small. */}
        <span className="truncate sm:hidden">{christmas ? <><b className="text-amber-200">Merry Christmas!</b> </> : null}WorshipHQ Live is free.</span>
        <Link href="/live" className="shrink-0 font-semibold underline underline-offset-4 hover:text-white">Get it<span className="hidden sm:inline"> now</span></Link>
      </div>
    </div>
  );
}

export function ChristmasLiveSection({ christmas, downloadReady }: { christmas: boolean; downloadReady: boolean }) {
  return (
    <section className="relative isolate overflow-hidden bg-evergreen-deep py-16 text-parchment sm:py-20">
      {christmas && (
        <>
          <Image src="/marketing/christmas/tree.webp" alt="" fill sizes="100vw" className="-z-20 object-cover" />
          <div className="absolute inset-0 -z-10 bg-gradient-to-r from-[#1c0709]/95 via-[#2a0a0e]/85 to-[#1c0709]/55" />
        </>
      )}
      <div className="mx-auto grid max-w-6xl items-center gap-10 px-5 lg:grid-cols-[1fr_1.1fr]">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-amber-200">{christmas ? "Our Christmas gift to every church" : "New from WorshipHQ"}</p>
          <h2 className="mt-3 font-display text-4xl font-bold leading-tight sm:text-5xl">WorshipHQ Live is here</h2>
          <p className="mt-4 max-w-xl text-lg leading-relaxed text-parchment/85">
            Songs, Bible verses and sermon points on your church screen in one click. Church presentation software made for
            media teams, and free for every church.
          </p>
          <div className="mt-7 flex flex-wrap gap-3">
            <Link href="/live" className="inline-flex items-center gap-2 rounded-full bg-parchment px-6 py-3 text-sm font-semibold text-evergreen-deep hover:bg-white">
              {downloadReady ? <><Download className="size-4" aria-hidden /> Download for Windows</> : <><MonitorPlay className="size-4" aria-hidden /> See WorshipHQ Live</>}
            </Link>
            <Link href="/live" className="inline-flex items-center rounded-full border border-parchment/40 px-6 py-3 text-sm font-semibold text-parchment hover:bg-white/10">
              See what it does
            </Link>
          </div>
        </div>
        <div className="overflow-hidden rounded-2xl border border-white/15 shadow-[0_30px_80px_-30px_rgba(0,0,0,0.7)]">
          <LivePromoScreen />
        </div>
      </div>
    </section>
  );
}
