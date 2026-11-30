"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, Circle, Loader2, Sparkles } from "lucide-react";
import { setChristmas } from "@/app/actions/admin-promotions";

export type ChristmasState = {
  launched: boolean; stepUp: boolean; liveFree: boolean; liveFreeEnd: string | null; maxIncludesLive: boolean;
  trialsOff: boolean; panelOn: boolean;
};

/**
 * One switch for the December release: everything it does is listed, with a tick for what is already on. Each part
 * can still be changed on its own below (Promotions) or in Free trials and Live panel.
 */
export function ChristmasSwitch({ state }: { state: ChristmasState }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [ask, setAsk] = useState<null | "on" | "off">(null);
  const [note, setNote] = useState("");
  const allOn = state.launched && state.stepUp && state.liveFree && state.liveFreeEnd === "2027-04-04" && state.maxIncludesLive && state.trialsOff && state.panelOn;

  const items: [boolean, string][] = [
    [state.launched, "WorshipHQ Live launched: on the website, download open, anyone can sign in"],
    [state.stepUp, "Every church on the next plan up, 1 to 31 December (paid churches while paid up)"],
    [state.liveFree && state.liveFreeEnd === "2027-04-04", "WorshipHQ Live free for every church until 4 April 2027"],
    [state.maxIncludesLive, "Max includes WorshipHQ Live"],
    [state.trialsOff, "Plan trials switched off (the step-up replaces them)"],
    [state.panelOn, "WorshipHQ Live panel in dashboards, and the banner on phones"],
  ];

  const go = (on: boolean) => start(async () => {
    const r = await setChristmas(on).catch(() => null);
    setAsk(null);
    setNote(r?.ok ? (on ? "Christmas is live. Churches see it within a minute." : "December step-up and the panel are off. WorshipHQ Live stays launched and free.") : (r?.error ?? "That didn't work. Try again."));
    router.refresh();
  });

  return (
    <section className={`mt-8 rounded-2xl border p-6 ${allOn ? "border-emerald-400/40 bg-emerald-400/5" : "border-amber-400/40 bg-amber-400/5"}`}>
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="flex flex-1 items-center gap-2 text-lg font-bold text-white"><Sparkles className="size-5 text-amber-300" /> Christmas release</h2>
        <span className={`rounded-full px-3 py-1 text-xs font-bold ${allOn ? "bg-emerald-400/15 text-emerald-300" : "bg-amber-400/15 text-amber-300"}`}>{allOn ? "Live" : "Not live yet"}</span>
      </div>
      <p className="mt-1 text-sm text-white/60">One switch for everything planned for December. Each part can still be changed on its own below.</p>
      <ul className="mt-4 grid gap-1.5 text-sm">
        {items.map(([done, text]) => (
          <li key={text} className="flex items-start gap-2 text-white/85">
            {done ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-400" /> : <Circle className="mt-0.5 size-4 shrink-0 text-white/30" />}
            {text}
          </li>
        ))}
      </ul>
      <div className="mt-5">
        {ask ? (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-400/40 bg-amber-400/10 p-3 text-sm text-white">
            <span className="flex-1">{ask === "on" ? "Switch everything above on now? Churches see it within a minute." : "Turn off the December step-up and the panel? WorshipHQ Live stays launched and free until 4 April."}</span>
            <button onClick={() => go(ask === "on")} disabled={pending} className="flex h-9 items-center gap-2 rounded-lg bg-teal-500 px-4 font-semibold hover:bg-teal-400 disabled:opacity-60">
              {pending && <Loader2 className="size-4 animate-spin" />} {pending ? "Working..." : ask === "on" ? "Yes, go live" : "Yes, turn off"}
            </button>
            <button onClick={() => setAsk(null)} disabled={pending} className="h-9 rounded-lg px-3 font-semibold text-white/70 hover:text-white">Cancel</button>
          </div>
        ) : (
          <div className="flex flex-wrap gap-2">
            {!allOn && <button onClick={() => { setNote(""); setAsk("on"); }} className="h-11 rounded-lg bg-teal-500 px-6 text-sm font-bold text-white hover:bg-teal-400">Go live for Christmas</button>}
            {(state.stepUp || state.panelOn) && <button onClick={() => { setNote(""); setAsk("off"); }} className="h-11 rounded-lg border border-white/20 px-5 text-sm font-semibold text-white hover:bg-white/10">Turn off the December part</button>}
          </div>
        )}
        {note && <p className="mt-2 text-sm font-semibold text-teal-300">{note}</p>}
      </div>
    </section>
  );
}
