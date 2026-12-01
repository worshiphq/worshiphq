import "server-only";
import { db } from "@/lib/db";
import { fundKind } from "@/lib/giving/channels";
import { localParts, ymdInTz } from "@/lib/time/tz";
import { bandOf, readScoreSettings, SCORE_PARTS, type ScorePart, type ScoreRow, type ScoreSettings } from "@/lib/member-score-shared";

/**
 * Max › Member score, 0 to 100, for every active adult member over the last `months` months. Read-only.
 *
 * Each part is a share from 0 to 1, multiplied by the church's weight for it. A part the church has no data for at all
 * (no services held, no tithes ever recorded, no timed check-ins) is left out and the other weights are scaled up, so a
 * church is never marked down for what it does not record. Coming early only counts for people who have timed check-ins.
 * No amounts are shown anywhere: giving counts the MONTHS something was given, never how much.
 */
export async function computeMemberScores(churchId: string, months: number, now = new Date()): Promise<{ rows: ScoreRow[]; settings: ScoreSettings; used: ScorePart[]; from: Date }> {
  const from = new Date(now);
  from.setUTCMonth(from.getUTCMonth() - months);

  const [church, people, sessions, records, gifts, notes] = await Promise.all([
    db.church.findUnique({ where: { id: churchId }, select: { timezone: true, scoreSettings: true } }),
    db.person.findMany({
      where: { churchId, status: "active", OR: [{ ageGroup: null }, { ageGroup: "adult" }] },
      select: { id: true, firstName: true, lastName: true, memberId: true, photoUrl: true, joinedAt: true },
    }),
    db.attendanceSession.findMany({ where: { churchId, date: { gte: from, lte: now } }, select: { id: true, date: true } }),
    db.attendanceRecord.findMany({
      where: { churchId, personId: { not: null }, date: { gte: from, lte: now } },
      select: { personId: true, sessionId: true, date: true, method: true, session: { select: { slot: { select: { startMinute: true } } } } },
    }),
    db.gift.findMany({
      where: { churchId, personId: { not: null }, date: { gte: from, lte: now } },
      select: { personId: true, date: true, fund: { select: { name: true } } },
    }),
    db.memberNote.findMany({ where: { churchId, createdAt: { gte: from } }, select: { personId: true, points: true } }),
  ]);
  const tz = church?.timezone || "Africa/Accra";
  const settings = readScoreSettings(church?.scoreSettings);

  // Services held: sessions, or (for churches that only record by date) distinct service days.
  const sessionDays = new Map<string, number>();
  for (const s of sessions) sessionDays.set(s.id, s.date.getTime());
  const held = sessions.length;

  const attended = new Map<string, Set<string>>();
  const timing = new Map<string, { early: number; timed: number }>();
  for (const r of records) {
    const pid = r.personId!;
    const key = r.sessionId ?? `day:${ymdInTz(r.date, tz)}`;
    const set = attended.get(pid) ?? new Set<string>();
    set.add(key);
    attended.set(pid, set);
    const start = r.session?.slot?.startMinute;
    if (start !== undefined && start !== null && r.method !== "manual") {
      const p = localParts(r.date, tz);
      const t = timing.get(pid) ?? { early: 0, timed: 0 };
      t.timed++;
      if (p.hour * 60 + p.minute <= start + settings.graceMinutes) t.early++;
      timing.set(pid, t);
    }
  }

  const monthKey = (d: Date) => ymdInTz(d, tz).slice(0, 7);
  const titheMonths = new Map<string, Set<string>>();
  const giftMonths = new Map<string, Set<string>>();
  for (const g of gifts) {
    const target = fundKind(g.fund?.name) === "tithes" ? titheMonths : giftMonths;
    const set = target.get(g.personId!) ?? new Set<string>();
    set.add(monthKey(g.date));
    target.set(g.personId!, set);
  }
  const notePoints = new Map<string, number>();
  for (const n of notes) notePoints.set(n.personId, (notePoints.get(n.personId) ?? 0) + n.points);

  // Parts the church records at all. Notes always count once the church has written any.
  const used = SCORE_PARTS.map((p) => p.key).filter((k) =>
    settings.weights[k] > 0 && (
      k === "attendance" ? held > 0 || records.length > 0
      : k === "punctuality" ? timing.size > 0
      : k === "tithe" ? titheMonths.size > 0
      : k === "thanksgiving" ? giftMonths.size > 0
      : notes.length > 0));

  const rows: ScoreRow[] = people.map((p) => {
    // Someone who joined during the period is measured from when they joined, so new members are not marked down.
    const since = p.joinedAt > from ? p.joinedAt : from;
    const spanMonths = Math.max(1, Math.round((now.getTime() - since.getTime()) / (30.44 * 86_400_000)));
    const heldForThem = since > from ? sessions.filter((s) => (sessionDays.get(s.id) ?? 0) >= since.getTime()).length : held;
    const came = attended.get(p.id)?.size ?? 0;
    const t = timing.get(p.id);
    const tm = titheMonths.get(p.id)?.size ?? 0;
    const gm = giftMonths.get(p.id)?.size ?? 0;
    const np = notePoints.get(p.id) ?? 0;

    const share: Partial<Record<ScorePart, number>> = {};
    if (used.includes("attendance")) share.attendance = heldForThem > 0 ? Math.min(1, came / heldForThem) : came > 0 ? 1 : 0;
    if (used.includes("punctuality") && t && t.timed > 0) share.punctuality = t.early / t.timed;
    if (used.includes("tithe")) share.tithe = Math.min(1, tm / spanMonths);
    if (used.includes("thanksgiving")) share.thanksgiving = Math.min(1, gm / spanMonths);
    if (used.includes("notes")) share.notes = Math.min(1, np / 10);

    let got = 0, out = 0;
    for (const [k, v] of Object.entries(share) as [ScorePart, number][]) { got += v * settings.weights[k]; out += settings.weights[k]; }
    const score = out > 0 ? Math.round((got / out) * 100) : 0;
    return {
      personId: p.id, name: `${p.firstName} ${p.lastName}`.trim(), memberId: p.memberId, photoUrl: p.photoUrl,
      score, band: bandOf(score), attended: came, held: heldForThem,
      early: t && t.timed > 0 ? Math.round((t.early / t.timed) * 100) : null, timed: t?.timed ?? 0,
      titheMonths: tm, giftMonths: gm, months: spanMonths, notePoints: np,
    };
  });
  return { rows, settings, used, from };
}
