import "server-only";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const day = (d: Date) => d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Africa/Accra" });

/** The members who have stopped coming, as an email table: name, phone, weeks, last seen. */
export function awayListHtml(
  church: string, word: string, weeks: number,
  members: { name: string; phone: string | null; weeksAway: number; lastSeen: Date }[],
  intro?: string,
): string {
  const rows = members.map((m) => `<tr><td style="padding:6px 10px;border-bottom:1px solid #eee">${esc(m.name)}</td><td style="padding:6px 10px;border-bottom:1px solid #eee">${esc(m.phone ?? "-")}</td><td style="padding:6px 10px;border-bottom:1px solid #eee;text-align:right">${m.weeksAway}</td><td style="padding:6px 10px;border-bottom:1px solid #eee">${esc(day(m.lastSeen))}</td></tr>`).join("");
  return `<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.5;color:#111;max-width:640px">
${intro ? `<p>${esc(intro)}</p>` : ""}
<h2 style="font-size:18px;margin:12px 0">${esc(word)}: ${members.length} member${members.length === 1 ? "" : "s"} at ${esc(church)}</h2>
<p style="color:#6b7280">Not seen at church for ${weeks} week${weeks === 1 ? "" : "s"} or more, longest first.</p>
${members.length ? `<table style="border-collapse:collapse;width:100%;font-size:14px"><thead><tr style="text-align:left;color:#6b7280;font-size:12px"><th style="padding:6px 10px">Name</th><th style="padding:6px 10px">Phone</th><th style="padding:6px 10px;text-align:right">Weeks</th><th style="padding:6px 10px">Last here</th></tr></thead><tbody>${rows}</tbody></table>` : "<p>Nobody right now.</p>"}
</div>`;
}
