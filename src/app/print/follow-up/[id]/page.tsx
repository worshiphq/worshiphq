import { notFound } from "next/navigation";
import { requireModule, assertPlanFeature } from "@/lib/auth";
import { loadFollowUpDoc, docDate } from "@/lib/follow-ups/report-doc";
import { PrintBar } from "./print-bar";

export const metadata = { title: "Follow-up report" };

/** One follow-up on a clean page with the church's name and logo, for printing or saving as a PDF for a file. */
export default async function PrintFollowUp({ params }: { params: Promise<{ id: string }> }) {
  const session = await requireModule("follow-ups");
  assertPlanFeature(session, "follow-ups");
  const { id } = await params;
  const doc = await loadFollowUpDoc(session.churchId, id);
  if (!doc) notFound();
  const row = (k: string, v: string) => (
    <div className="grid grid-cols-[8.5rem_1fr] gap-3 py-1 text-sm"><span className="text-neutral-500">{k}</span><span>{v}</span></div>
  );

  return (
    <div className="min-h-dvh bg-neutral-100 py-8 print:bg-white print:py-0">
      <PrintBar />
      <article className="mx-auto max-w-[210mm] bg-white p-10 text-neutral-900 shadow-sm print:max-w-none print:p-0 print:shadow-none">
        <header className="flex items-center gap-4 border-b-2 border-neutral-800 pb-4">
          {/* eslint-disable-next-line @next/next/no-img-element -- the church's own logo, any source */}
          {doc.church.logoUrl && <img src={doc.church.logoUrl} alt="" className="size-16 object-contain" />}
          <div className="min-w-0 flex-1">
            <div className="text-xl font-bold">{doc.church.name}</div>
            <div className="text-sm uppercase tracking-widest text-neutral-500">Follow-up report</div>
          </div>
          <div className="text-right text-xs text-neutral-500">Printed {docDate(new Date(), true)}<br />by {session.name}</div>
        </header>

        <h1 className="mt-6 text-2xl font-bold">{doc.title}</h1>
        <section className="mt-3">
          {row("Person", doc.who ?? "-")}
          {row("Phone", doc.phone ?? "-")}
          {row("Kind", doc.type)}
          {row("Status", doc.status)}
          {row("Assigned to", doc.assignees.join(", ") || "Nobody yet")}
          {row("Opened", docDate(doc.created))}
          {row("Due", docDate(doc.due))}
          {doc.completed && row("Finished", docDate(doc.completed))}
        </section>
        {doc.note && (
          <section className="mt-5">
            <h2 className="text-sm font-semibold uppercase tracking-wider text-neutral-500">Note</h2>
            <p className="mt-1 whitespace-pre-line text-sm">{doc.note}</p>
          </section>
        )}

        <section className="mt-6">
          <h2 className="text-sm font-semibold uppercase tracking-wider text-neutral-500">Reports</h2>
          {doc.reports.length === 0 ? <p className="mt-2 text-sm text-neutral-500">No reports yet.</p> : doc.reports.map((r, i) => (
            <div key={i} className="break-inside-avoid border-t border-neutral-200 py-3">
              <div className="text-xs text-neutral-500">{docDate(r.at, true)} · {r.by} · {r.method}</div>
              <div className="mt-0.5 font-semibold">{r.outcome}</div>
              {r.note && <p className="mt-1 whitespace-pre-line text-sm">{r.note}</p>}
            </div>
          ))}
        </section>

        <footer className="mt-10 grid grid-cols-2 gap-10 pt-8 text-xs text-neutral-500">
          <div className="border-t border-neutral-400 pt-1">Signed (follow-up team)</div>
          <div className="border-t border-neutral-400 pt-1">Seen by (pastor)</div>
        </footer>
      </article>
    </div>
  );
}
