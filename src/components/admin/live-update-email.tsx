"use client";

import { useState, useTransition } from "react";
import { sendUpdateEmails, type UpdateSendResult } from "@/app/actions/admin-live-update";

type Props = {
  latest: string | null;
  total: number;       // churches behind the latest, with an email
  noEmail: number;
  upToDate: number;
  unknown: number;
  defaultSubject: string;
  defaultBody: string;
  sample: { church: string; version: string }[];
};

const input = "w-full rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-sm text-white focus-visible:border-teal-400/60 focus-visible:outline-none";

export function LiveUpdateEmail({ latest, total, noEmail, upToDate, unknown, defaultSubject, defaultBody, sample }: Props) {
  const [subject, setSubject] = useState(defaultSubject);
  const [body, setBody] = useState(defaultBody);
  const [confirm, setConfirm] = useState(false);
  const [result, setResult] = useState<UpdateSendResult | null>(null);
  const [pending, start] = useTransition();

  if (!latest) {
    return <p className="text-sm text-white/50">No published version yet, so there is nothing to tell churches about.</p>;
  }

  function send() {
    setResult(null);
    start(async () => {
      const r = await sendUpdateEmails({ subject, body });
      setResult(r);
      setConfirm(false);
    });
  }

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap gap-2 text-sm">
        <span className="rounded-lg border border-teal-400/30 bg-teal-400/10 px-3 py-1 text-teal-200"><b>{total}</b> behind {latest} · will be emailed</span>
        <span className="rounded-lg border border-white/10 bg-white/5 px-3 py-1 text-white/70">{upToDate} already up to date</span>
        {unknown > 0 && <span className="rounded-lg border border-white/10 bg-white/5 px-3 py-1 text-white/70">{unknown} version unknown (counted as behind)</span>}
        {noEmail > 0 && <span className="rounded-lg border border-amber-400/30 bg-amber-400/10 px-3 py-1 text-amber-200">{noEmail} behind but no email on file</span>}
      </div>

      {sample.length > 0 && (
        <p className="text-xs text-white/50">
          For example: {sample.map((s) => `${s.church} (${s.version})`).join(" · ")}{total > sample.length ? ` … and ${total - sample.length} more` : ""}
        </p>
      )}

      <label className="grid gap-1 text-sm">
        <span className="text-white/60">Subject</span>
        <input className={input} value={subject} onChange={(e) => setSubject(e.target.value)} />
      </label>

      <label className="grid gap-1 text-sm">
        <span className="text-white/60">Message</span>
        <textarea className={`${input} min-h-[200px] font-mono`} value={body} onChange={(e) => setBody(e.target.value)} />
      </label>
      <p className="-mt-2 text-xs text-white/40">
        You can use <code className="text-white/60">{"{{name}}"}</code> (the contact&rsquo;s first name) and <code className="text-white/60">{"{{church}}"}</code> in the subject or message. Each church gets its own branded email, logged in its communications history. Churches that opted out of emails are left out.
      </p>

      {result && (
        result.ok ? (
          <div className="rounded-lg border border-teal-400/30 bg-teal-400/10 p-3 text-sm text-teal-100">
            Sent to <b>{result.sent}</b> of {result.total} church{result.total === 1 ? "" : "es"}.
            {result.failed > 0 && ` ${result.failed} failed.`}
            {result.stoppedAtLimit && " Stopped early — today's email allowance is used up; send the rest tomorrow."}
          </div>
        ) : (
          <div className="rounded-lg border border-red-400/30 bg-red-400/10 p-3 text-sm text-red-200">{result.error}</div>
        )
      )}

      {!confirm ? (
        <button
          type="button"
          onClick={() => setConfirm(true)}
          disabled={pending || total === 0}
          className="justify-self-start rounded-lg bg-teal-500 px-4 py-2 text-sm font-semibold text-white hover:bg-teal-400 disabled:opacity-50"
        >
          Email {total} church{total === 1 ? "" : "es"} on an old version…
        </button>
      ) : (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-400/30 bg-amber-400/10 p-3">
          <span className="text-sm text-amber-100">Send this email to <b>{total}</b> church{total === 1 ? "" : "es"} now?</span>
          <button type="button" onClick={send} disabled={pending} className="rounded-lg bg-teal-500 px-4 py-2 text-sm font-semibold text-white hover:bg-teal-400 disabled:opacity-50">
            {pending ? "Sending…" : "Yes, send now"}
          </button>
          <button type="button" onClick={() => setConfirm(false)} disabled={pending} className="rounded-lg px-3 py-2 text-sm text-white/70 hover:text-white">Cancel</button>
        </div>
      )}
    </div>
  );
}
