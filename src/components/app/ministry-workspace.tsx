"use client";

import { useState, useTransition } from "react";
import { Loader2, MessageSquare, Send, Users } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/input";
import { useFeedback } from "@/components/ui/feedback";
import { sendMinistrySms } from "@/app/actions/ministries";

type Ministry = { id: string; name: string; meetingNote: string | null };
type Tab = "members" | "messaging";

/** The ministry workspace: the full People list (view, edit, biometrics - scoped to this ministry) plus bulk SMS. */
export function MinistryWorkspace({ ministry, membersTab, hasSms, canManage }: { ministry: Ministry; membersTab: React.ReactNode; hasSms: boolean; canManage: boolean }) {
  const [tab, setTab] = useState<Tab>("members");
  const tabs: { key: Tab; label: string; icon: typeof Users }[] = [
    { key: "members", label: "Members", icon: Users },
    ...(hasSms ? [{ key: "messaging" as Tab, label: "Send SMS", icon: MessageSquare }] : []),
  ];

  return (
    <div>
      <nav aria-label="Ministry sections" className="mb-5 inline-flex gap-0.5 rounded-xl border border-line bg-surface-2 p-1 text-sm">
        {tabs.map((t) => (
          <button key={t.key} type="button" onClick={() => setTab(t.key)} className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-medium ${tab === t.key ? "bg-surface text-ink shadow-sm" : "text-ink-muted hover:text-ink"}`}>
            <t.icon className="size-4" /> {t.label}
          </button>
        ))}
      </nav>

      <div className={tab === "members" ? "" : "hidden"}>{membersTab}</div>
      {tab === "messaging" && hasSms && <MessagingTab ministry={ministry} canManage={canManage} />}
    </div>
  );
}

function MessagingTab({ ministry, canManage }: { ministry: Ministry; canManage: boolean }) {
  const { toast } = useFeedback();
  const [message, setMessage] = useState("");
  const [sending, startSend] = useTransition();
  const [result, setResult] = useState<string | null>(null);

  const send = () => {
    if (!window.confirm(`Send this SMS to everyone in ${ministry.name} who has a phone number?`)) return;
    startSend(async () => {
      const r = await sendMinistrySms(ministry.id, message);
      if (!r.ok) { toast(r.error, "error"); return; }
      setResult(`Sent to ${r.sent} of ${r.recipients}${r.noPhone ? `. ${r.noPhone} member${r.noPhone === 1 ? " has" : "s have"} no phone and were skipped` : ""}. ${r.balance} credits left.`);
      toast(`Sent to ${r.sent} member${r.sent === 1 ? "" : "s"}`, "success");
      setMessage("");
    });
  };

  return (
    <Card className="max-w-xl p-5">
      <h2 className="flex items-center gap-2 font-display text-lg font-semibold"><MessageSquare className="size-5 text-primary" /> Text {ministry.name}</h2>
      <p className="mt-1 text-sm text-ink-muted">One message to every member of this ministry who has a phone number. It uses your church&rsquo;s SMS credits.</p>
      {!canManage ? (
        <p className="mt-4 text-sm text-ink-muted">You can view this ministry but not send messages.</p>
      ) : (
        <>
          <Textarea className="mt-4 min-h-28" value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Dear {name}, our {church} meeting is this Tuesday at 6pm. God bless you." maxLength={800} />
          <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-xs text-ink-faint">
            <span className="flex flex-wrap items-center gap-1.5">
              Insert:
              {(["{name}", "{full_name}", "{church}"] as const).map((tag) => (
                <button key={tag} type="button" onClick={() => setMessage((v) => `${v}${tag}`)} className="rounded-md border border-line bg-surface-2 px-1.5 py-0.5 font-mono text-ink-muted hover:bg-surface">{tag}</button>
              ))}
              <span className="text-ink-faint">({"{name}"} = first name, {"{full_name}"} = full name, {"{church}"} = your church)</span>
            </span>
            <span>{message.length}/800</span>
          </div>
          <Button type="button" className="mt-2" disabled={sending || !message.trim()} onClick={send}>
            {sending ? <><Loader2 className="animate-spin" /> Sending…</> : <><Send /> Send to the ministry</>}
          </Button>
          {result && <p className="mt-3 rounded-xl border border-success/30 bg-success/10 p-3 text-sm text-ink">{result}</p>}
        </>
      )}
    </Card>
  );
}
