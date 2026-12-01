import "server-only";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { LIVE_CHURCH } from "@/lib/live-church";
import { onlyWithFeature } from "@/lib/plan-gate-batch";
import { timeReached, ymdInTz } from "@/lib/time/tz";
import { sendEmail } from "@/lib/integrations/email";
import { forEachChurch, type Deadline } from "@/lib/automations/pool";
import { daysUntilDate, inWords, monthsUntil, retirementDate } from "@/lib/staff-retirement";

export type ComingItem = { staffId: string; name: string; jobTitle: string | null; kind: "retire" | "contract"; date: Date; extended: boolean };
type Settings = { retireAge: number; retireNoticeMonths: number; contractNoticeDays: number };

/** Retirements and contract ends for active staff, soonest first, within `horizonDays` (past ones up to 30 days ago). */
export async function staffComingUp(churchId: string, settings: Settings, now = new Date(), horizonDays = 366): Promise<ComingItem[]> {
  const staff = await db.staffMember.findMany({
    where: { churchId, status: { not: "left" }, OR: [{ dateOfBirth: { not: null } }, { retireOn: { not: null } }, { contractEndsOn: { not: null } }] },
    select: { id: true, firstName: true, lastName: true, jobTitle: true, dateOfBirth: true, retireOn: true, contractEndsOn: true },
  });
  const out: ComingItem[] = [];
  for (const s of staff) {
    const name = `${s.firstName} ${s.lastName}`.trim();
    const r = retirementDate(s.dateOfBirth, s.retireOn, settings.retireAge);
    if (r) { const d = daysUntilDate(r, now); if (d >= -30 && d <= horizonDays) out.push({ staffId: s.id, name, jobTitle: s.jobTitle, kind: "retire", date: r, extended: !!s.retireOn }); }
    if (s.contractEndsOn) { const d = daysUntilDate(s.contractEndsOn, now); if (d >= -30 && d <= horizonDays) out.push({ staffId: s.id, name, jobTitle: s.jobTitle, kind: "contract", date: s.contractEndsOn, extended: false }); }
  }
  return out.sort((a, b) => a.date.getTime() - b.date.getTime());
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const real = (e: string | null | undefined): e is string => !!e && !e.endsWith("@invite.worshiphq.app");
const day = (d: Date) => d.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

function line(i: ComingItem, now: Date) {
  const who = `${i.name}${i.jobTitle ? ` (${i.jobTitle})` : ""}`;
  return i.kind === "retire"
    ? `${who} retires on ${day(i.date)}, ${inWords(i.date, now)}${i.extended ? " (extended date)" : ""}.`
    : `${who}: contract ends on ${day(i.date)}, ${inWords(i.date, now)}. Renew it or plan the handover.`;
}

/**
 * Once a month per person (from 8am local, on the first run of the month): retirements within the notice months, and
 * contracts within the notice days. A contract also gets one last reminder in its final week. Emails go to the Main Admin,
 * Admins, Pastors and anyone with payroll access. An extension (a new date) simply moves the reminders.
 */
export async function runStaffAlerts(now = new Date(), ignoreHour = false, deadline?: Deadline) {
  const candidates = await db.church.findMany({
    where: { ...LIVE_CHURCH, staffMembers: { some: { status: { not: "left" }, OR: [{ dateOfBirth: { not: null } }, { retireOn: { not: null } }, { contractEndsOn: { not: null } }] } } },
    select: { id: true, name: true, timezone: true },
  });
  const churches = await onlyWithFeature(candidates, "payroll");
  let emails = 0;
  const pool = await forEachChurch(churches, async (church) => {
    if (!ignoreHour && !timeReached(now, church.timezone, 8, 0)) return;
    const settings = await db.payrollSettings.findUnique({ where: { churchId: church.id }, select: { retireAge: true, retireNoticeMonths: true, contractNoticeDays: true, staffAlertsOn: true } });
    const cfg = { retireAge: settings?.retireAge ?? 60, retireNoticeMonths: settings?.retireNoticeMonths ?? 6, contractNoticeDays: settings?.contractNoticeDays ?? 60 };
    if (settings && !settings.staffAlertsOn) return;
    const month = ymdInTz(now, church.timezone).slice(0, 7);
    const items = (await staffComingUp(church.id, cfg, now, 400)).filter((i) => {
      const d = daysUntilDate(i.date, now);
      if (d < 0) return false;
      return i.kind === "retire" ? monthsUntil(i.date, now) < cfg.retireNoticeMonths : d <= cfg.contractNoticeDays;
    });
    if (!items.length) return;

    // Claim each reminder before sending, so two runs on the same day never both send it.
    const due: ComingItem[] = [];
    for (const i of items) {
      const key = i.kind === "contract" && daysUntilDate(i.date, now) <= 7 ? `${month}-week` : month;
      const field = i.kind === "retire" ? "retireAlertedFor" : "contractAlertedFor";
      const claimed = await db.staffMember.updateMany({
        where: { id: i.staffId, churchId: church.id, OR: [{ [field]: null }, { [field]: { not: key } }], ...(key === month ? { NOT: { [field]: `${month}-week` } } : {}) },
        data: { [field]: key },
      });
      if (claimed.count) due.push(i);
    }
    if (!due.length) return;

    const users = await db.user.findMany({
      where: { churchId: church.id, staffPortalOnly: false, OR: [{ role: { in: ["Owner", "Admin", "Pastor"] } }, { payrollAccess: { not: null } }] },
      select: { email: true },
    });
    const to = [...new Set(users.map((u) => u.email).filter(real))];
    if (!to.length) return;
    const base = env.NEXT_PUBLIC_APP_URL.replace(/\/$/, "");
    const html = `<div style="font-family:system-ui,sans-serif;max-width:560px;color:#1c1a16">
      <h2 style="margin:0 0 6px;color:#0d7377">Staff retirements and contracts</h2>
      <p style="margin:0 0 14px;color:#6b6456">${esc(church.name)}</p>
      <ul style="padding-left:18px">${due.map((i) => `<li style="margin:6px 0">${esc(line(i, now))}</li>`).join("")}</ul>
      <p style="margin:14px 0 0;color:#6b6456;font-size:13px">If a date has been extended, open the staff member, choose Edit and set the new date. The reminders move with it.</p>
      <p style="margin-top:18px"><a href="${base}/app/staff" style="background:#0d7377;color:#fff;padding:10px 18px;border-radius:10px;text-decoration:none;font-weight:600">Open Staff</a></p>
    </div>`;
    const r = await sendEmail({ to, subject: `${due.length === 1 ? "A staff date" : `${due.length} staff dates`} coming up - ${church.name}`, html, churchId: church.id });
    if (r.ok) emails++;
  }, { deadline, label: "staffAlerts" });
  return { churches: churches.length, emails, ...pool };
}
