import "server-only";
import { db } from "@/lib/db";
import { methodLabel, outcomeLabel } from "@/lib/follow-ups/outcomes";

const TYPE_LABEL: Record<string, string> = { new_visitor: "Visitor", new_member: "New member", pastoral: "Pastoral care", custom: "Task" };
const STATUS_LABEL: Record<string, string> = { open: "Open", in_progress: "In progress", done: "Done" };

export type FollowUpDoc = {
  church: { name: string; logoUrl: string | null };
  id: string;
  title: string;
  who: string | null;
  phone: string | null;
  type: string;
  status: string;
  note: string | null;
  created: Date;
  due: Date | null;
  completed: Date | null;
  assignees: string[];
  reports: { at: Date; by: string; method: string; outcome: string; note: string | null }[];
};

/** One follow-up and its reports, ready to print or email. Null if it is not this church's. */
export async function loadFollowUpDoc(churchId: string, id: string): Promise<FollowUpDoc | null> {
  const f = await db.followUp.findFirst({
    where: { id, churchId },
    select: {
      id: true, title: true, type: true, status: true, note: true, createdAt: true, dueDate: true, completedAt: true,
      church: { select: { name: true, logoUrl: true } },
      person: { select: { firstName: true, lastName: true, phone: true } },
      visitor: { select: { firstName: true, lastName: true, phone: true } },
      assignees: { select: { user: { select: { name: true } } } },
      reports: { orderBy: { createdAt: "asc" }, select: { createdAt: true, authorName: true, method: true, outcome: true, note: true } },
    },
  });
  if (!f) return null;
  const p = f.person ?? f.visitor;
  return {
    church: f.church, id: f.id, title: f.title,
    who: p ? `${p.firstName} ${p.lastName}`.trim() : null, phone: p?.phone ?? null,
    type: TYPE_LABEL[f.type] ?? f.type, status: STATUS_LABEL[f.status] ?? f.status, note: f.note,
    created: f.createdAt, due: f.dueDate, completed: f.completedAt,
    assignees: f.assignees.map((a) => a.user.name),
    reports: f.reports.map((r) => ({ at: r.createdAt, by: r.authorName, method: methodLabel(r.method), outcome: outcomeLabel(r.outcome), note: r.note })),
  };
}

export const docDate = (d: Date | null, time = false) =>
  d ? d.toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", ...(time ? { hour: "2-digit", minute: "2-digit" } : {}), timeZone: "Africa/Accra" }) : "-";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const lines = (s: string) => esc(s).replace(/\n/g, "<br>");

/** The same report as an email. Everything a person typed is escaped. */
export function followUpDocHtml(doc: FollowUpDoc, opts: { from: string; message?: string; link: string }): string {
  const row = (k: string, v: string) => `<tr><td style="padding:4px 12px 4px 0;color:#6b7280;white-space:nowrap;vertical-align:top">${k}</td><td style="padding:4px 0;color:#111">${v}</td></tr>`;
  const reports = doc.reports.length
    ? doc.reports.map((r) => `<div style="border-top:1px solid #e5e7eb;padding:10px 0"><div style="font-size:13px;color:#6b7280">${esc(docDate(r.at, true))} · ${esc(r.by)} · ${esc(r.method)}</div><div style="font-weight:600;margin-top:2px">${esc(r.outcome)}</div>${r.note ? `<div style="margin-top:4px">${lines(r.note)}</div>` : ""}</div>`).join("")
    : `<p style="color:#6b7280">No reports yet.</p>`;
  return `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.5;color:#111;max-width:620px;margin:0 auto">
<p><b>${esc(opts.from)}</b> sent you this follow-up report from ${esc(doc.church.name)}.</p>
${opts.message ? `<div style="background:#f3f4f6;border-radius:10px;padding:12px 14px;margin:0 0 16px">${lines(opts.message)}</div>` : ""}
<h2 style="font-size:19px;margin:16px 0 8px">${esc(doc.title)}</h2>
<table style="border-collapse:collapse;font-size:14px">${row("Person", esc(doc.who ?? "-"))}${row("Phone", esc(doc.phone ?? "-"))}${row("Kind", esc(doc.type))}${row("Status", esc(doc.status))}${row("Assigned to", esc(doc.assignees.join(", ") || "Nobody yet"))}${row("Opened", esc(docDate(doc.created)))}${row("Due", esc(docDate(doc.due)))}${doc.completed ? row("Finished", esc(docDate(doc.completed))) : ""}</table>
${doc.note ? `<p style="margin-top:12px"><b>Note:</b><br>${lines(doc.note)}</p>` : ""}
<h3 style="font-size:16px;margin:18px 0 4px">Reports</h3>${reports}
<p style="margin-top:22px"><a href="${esc(opts.link)}" style="background:#0d7377;color:#fff;padding:10px 16px;border-radius:8px;text-decoration:none">Open or print it in WorshipHQ</a></p>
</div>`;
}
