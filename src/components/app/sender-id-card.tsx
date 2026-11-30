"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Loader2, Lock, BadgeCheck } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { useFeedback } from "@/components/ui/feedback";
import { requestSenderId } from "@/app/actions/settings";
import { startSenderAddonPayment, verifySenderAddonPayment } from "@/app/actions/sender-addon";
import { usePaystack } from "@/components/payments/use-paystack";
import { SENDER_ADDON_GHS } from "@/config/sender-id";

/** Where the church stands with its own sender name (from lib/billing/sender-addon). */
export type SenderAddonView = {
  plan: string;
  allowed: boolean;
  reason: "max" | "addon" | "unpaid" | "starter-approved" | "not-approved";
  due: { ghs: number; months: number; until: string } | null;
  paidUntil: string | null;
};

const longDate = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });

/**
 * Pay the Sender ID add-on for the time the plan is already paid for. Used on the SMS Settings and Billing tabs.
 * Also finishes a payment when the church comes back from the hosted checkout (?addon=<reference>).
 */
export function SenderAddonPay({ addon, isOwner }: { addon: SenderAddonView; isOwner: boolean }) {
  const { toast } = useFeedback();
  const router = useRouter();
  const params = useSearchParams();
  const { start } = usePaystack();
  const [busy, setBusy] = useState<"pay" | "check" | null>(null);
  const checked = useRef(false);

  async function confirm(ref: string) {
    setBusy("check");
    try {
      const r = await verifySenderAddonPayment(ref);
      if ("error" in r && r.error) toast(r.error, "error");
      else toast("Paid. You can now use your own sender name.", "success");
      router.refresh();
    } finally {
      setBusy(null);
    }
  }

  const back = params.get("addon");
  useEffect(() => {
    if (!back || checked.current) return;
    checked.current = true;
    void confirm(back);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [back]);

  if (!addon.due) return null;

  async function pay() {
    setBusy("pay");
    try {
      const r = await startSenderAddonPayment();
      if ("error" in r && r.error) { toast(r.error, "error"); setBusy(null); return; }
      if (!("payment" in r) || !r.payment) { setBusy(null); return; }
      await start(r.payment, {
        onSuccess: (ref) => confirm(ref),
        onCancel: () => setBusy(null),
        onError: (m) => { toast(m, "error"); setBusy(null); },
      });
    } catch (e) {
      toast((e as Error).message || "Something went wrong.", "error");
      setBusy(null);
    }
  }

  return (
    <div className="flex flex-col gap-3 rounded-xl border border-primary/30 bg-primary/5 p-4 sm:flex-row sm:items-center">
      <BadgeCheck className="size-5 shrink-0 text-primary" />
      <div className="min-w-0 flex-1 text-sm">
        <div className="font-medium">Your own sender name is approved</div>
        <p className="mt-0.5 text-ink-muted">
          GHS {addon.due.ghs} covers the add-on until {longDate(addon.due.until)}, when your Pro plan renews. After that it is part of your plan payment (GHS {SENDER_ADDON_GHS} a month).
        </p>
      </div>
      {isOwner ? (
        <Button onClick={pay} disabled={!!busy} className="shrink-0">
          {busy === "pay" ? <><Loader2 className="size-4 animate-spin" /> Opening payment…</> : busy === "check" ? <><Loader2 className="size-4 animate-spin" /> Checking payment…</> : `Pay GHS ${addon.due.ghs} for Sender ID`}
        </Button>
      ) : (
        <span className="shrink-0 text-xs text-ink-faint">The Main Admin can pay this.</span>
      )}
    </div>
  );
}

/** Settings, SMS Settings: ask for your church's own SMS sender name (Max, or Pro with the add-on). */
export function SenderIdCard({ current, status, addon, canManage, isOwner }: { current: string | null; status: string | null; addon: SenderAddonView; canManage: boolean; isOwner: boolean }) {
  const { toast } = useFeedback();
  const [value, setValue] = useState(current ?? "");
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await requestSenderId(value);
      if (r.ok) toast("Request sent. We will let you know when it is approved.", "success");
      else toast(r.error, "error");
    } catch (err) { toast((err as Error).message || "Something went wrong.", "error"); }
    finally { setBusy(false); }
  }

  const locked = (title: string, body: string, link?: { href: string; label: string }) => (
    <div className="mt-5 flex items-start gap-3 rounded-xl border border-line bg-surface-2 p-4">
      <Lock className="mt-0.5 size-5 shrink-0 text-ink-faint" />
      <div className="text-sm">
        <div className="font-medium">{title}</div>
        <p className="mt-1 text-ink-muted">{body}</p>
        {/* A full page load: Settings reads its tab (and ?upgrade=) when it opens, so a same-page link would do nothing. */}
        {link && <a href={link.href} className="mt-2 inline-block font-medium text-primary hover:underline">{link.label}</a>}
      </div>
    </div>
  );

  return (
    <Card className="p-6">
      <h3 className="font-display text-lg font-semibold">SMS Settings</h3>
      <p className="mt-1 text-sm text-ink-muted">
        Texts to your members go out under WorshipHQ&apos;s sender name, with a name line at the start of each message (choose it in Communications). With your own sender name, texts arrive from your church&apos;s name instead. It comes with Max, or as an add-on to Pro for GHS {SENDER_ADDON_GHS} a month.
      </p>

      {addon.allowed ? (
        <form onSubmit={submit} className="mt-5">
          {addon.reason === "addon" && addon.paidUntil && (
            <p className="mb-3 text-xs text-success">Sender ID add-on paid until {longDate(addon.paidUntil)}.</p>
          )}
          <Label>Request your own sender name (Sender ID)</Label>
          <Input value={value} onChange={(e) => setValue(e.target.value)} placeholder="GraceTemple" maxLength={11} disabled={!canManage} />
          <p className="mt-2 text-xs text-ink-faint">3 to 11 letters and numbers, no spaces or symbols. Networks must approve it, which can take a couple of weeks.</p>
          {current && (
            <div className="mt-4 text-sm">
              Status for <b>{current}</b>: <Badge variant="default">{status ?? "pending"}</Badge>
            </div>
          )}
          <Button type="submit" className="mt-5" disabled={!canManage || busy || value.trim().length < 3}>
            {busy ? <><Loader2 className="size-4 animate-spin" /> Sending…</> : "Submit request"}
          </Button>
        </form>
      ) : addon.due ? (
        <div className="mt-5"><SenderAddonPay addon={addon} isOwner={isOwner} /></div>
      ) : addon.reason === "unpaid" ? (
        locked("Your add-on comes with your next Pro payment", `Your own sender name is approved for your church. GHS ${SENDER_ADDON_GHS} a month is added to your Pro payment; once that is paid you can request your name here.${current && status === "approved" ? ` Until then your texts go out under WorshipHQ's sender with your name line.` : ""}`, { href: "/app/settings?tab=billing", label: "Go to Billing" })
      ) : addon.reason === "starter-approved" ? (
        locked("Approved with your move to Pro", `Your own sender name is approved for your church. It comes with the Pro plan, at GHS ${SENDER_ADDON_GHS} a month on top of Pro. Move to Pro in Billing and it is included in that payment.`, { href: "/app/settings?tab=billing&upgrade=pro", label: "Move to Pro" })
      ) : addon.plan === "pro" ? (
        locked("Your own sender name is an add-on for Pro", `For GHS ${SENDER_ADDON_GHS} a month on top of your plan, texts can arrive from your church's own name. Contact us to turn it on, or upgrade to Max, which includes it.`, { href: "/help", label: "Contact us" })
      ) : (
        locked("Your own sender name comes with Max", `Upgrade to Max to request a sender name such as GraceTemple, or ask us about the add-on for Pro (GHS ${SENDER_ADDON_GHS} a month). Every network has to approve the name, so it can take a few weeks. Until then, your texts go out with the name line you choose in Communications.`, { href: "/app/settings?tab=billing", label: "See plans" })
      )}
    </Card>
  );
}
