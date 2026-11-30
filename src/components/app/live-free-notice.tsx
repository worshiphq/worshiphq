import { MonitorPlay } from "lucide-react";
import { DismissibleNotice } from "@/components/app/dismissible-notice";
import type { PlanId } from "@/lib/plan-gate";
import { isChristmasSeason, liveFreeEndingSoon, liveFreeForAll, windowEnd, type Promotions } from "@/lib/promotions";

const fmt = (d: Date) => d.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

/**
 * After the Christmas banner: a quiet line that WorshipHQ Live is free until the end date, and from one month before
 * the end, a reminder that the free period is ending (shown again, as a new notice, so a closed one comes back).
 * Max churches are told it stays included.
 */
export function LiveFreeNotice({ paid, promotions }: { paid: PlanId; promotions: Promotions }) {
  if (!promotions.launch.on || !liveFreeForAll(promotions)) return null;
  // December and the first days of January belong to the Christmas banner.
  if (isChristmasSeason()) return null;
  const end = windowEnd(promotions.mediaFree)!;
  const ending = liveFreeEndingSoon(promotions);
  const keeps = paid === "max" && promotions.maxIncludesLive;
  const text = ending
    ? keeps
      ? `WorshipHQ Live's free period ends on ${fmt(end)}. Your Max plan includes it, so nothing changes for you.`
      : `WorshipHQ Live's free period ends on ${fmt(end)}. After that the basic app stays free, and some features need a paid plan. Max includes all of it.`
    : `WorshipHQ Live, our church presentation app, is free for every church until ${fmt(end)}.`;
  return (
    <DismissibleNotice id={ending ? `live-ending-${end.toISOString().slice(0, 10)}` : `live-free-${end.toISOString().slice(0, 10)}`} className="mb-4">
      <div role="status" className={`flex flex-col gap-3 rounded-xl border p-4 pr-10 text-sm sm:flex-row sm:items-center ${ending ? "border-warning/40 bg-warning/10" : "border-primary/30 bg-primary/5"}`}>
        <MonitorPlay className="size-5 shrink-0 text-primary" aria-hidden />
        <p className="min-w-0 flex-1 text-ink">{text}</p>
        <div className="flex shrink-0 gap-2">
          <a href="/api/media/download" className="rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90">Get WorshipHQ Live</a>
          {ending && !keeps && <a href="/app/settings?tab=billing" className="rounded-lg border border-line px-3 py-1.5 text-xs font-semibold text-ink hover:bg-surface-2">See Max</a>}
        </div>
      </div>
    </DismissibleNotice>
  );
}
