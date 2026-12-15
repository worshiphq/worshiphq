import { ListedNote } from "@/components/admin/listed-note";
import Link from "@/components/ui/app-link";
import { requireSuperAdmin } from "@/lib/auth";
import { db } from "@/lib/db";
import { LIVE_CHURCH } from "@/lib/live-church";
import { paidPlan } from "@/lib/plan-gate";
import { USAGE_LABELS } from "@/lib/usage-features";
import { AdminShell } from "@/components/admin/admin-shell";

export const dynamic = "force-dynamic";
export const metadata = { title: "Usage" };

const DAY = 86_400_000;
const TRACKING_FROM = "1 Dec 2026";
type Health = "active" | "slipping" | "asleep" | "none";
const HEALTH: Record<Health, { label: string; cls: string; hint: string }> = {
  active: { label: "Active", cls: "bg-emerald-500/15 text-emerald-300", hint: "Used in the last 7 days" },
  slipping: { label: "Slipping", cls: "bg-amber-500/15 text-amber-300", hint: "Last used 8 to 29 days ago" },
  asleep: { label: "Asleep", cls: "bg-red-500/15 text-red-300", hint: "Not used for 30 days or more" },
  none: { label: "No activity yet", cls: "bg-white/10 text-white/60", hint: `Nobody has signed in or opened WorshipHQ since counting began on ${TRACKING_FROM}` },
};
const input = "h-10 rounded-lg border border-white/10 bg-white/5 px-3 text-sm text-white focus-visible:border-teal-400/60 focus-visible:outline-none";
const fmt = (d: Date | null | undefined) => (d ? d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "Never");
const ago = (d: Date | null | undefined, now: Date) => {
  if (!d) return "Never";
  const days = Math.floor((now.getTime() - d.getTime()) / DAY);
  return days <= 0 ? "Today" : days === 1 ? "Yesterday" : `${days} days ago`;
};
const label = (f: string) => USAGE_LABELS[f] ?? f;

function healthOf(last: Date | null, now: Date): Health {
  if (!last) return "none";
  const days = (now.getTime() - last.getTime()) / DAY;
  return days < 7 ? "active" : days < 30 ? "slipping" : "asleep";
}

/**
 * SuperAdmin › Usage: which churches actually use WorshipHQ. Sign-ins, active days, who on the team, and which parts of the
 * app. Counted from 1 Dec 2026, at most once a day per person and part, so it is light on the server.
 */
export default async function UsagePage({ searchParams }: { searchParams: Promise<{ q?: string; plan?: string; health?: string; church?: string; sort?: string }> }) {
  const sa = await requireSuperAdmin();
  const sp = await searchParams;
  const now = new Date();
  const d7 = new Date(now.getTime() - 7 * DAY);
  const d30 = new Date(now.getTime() - 30 * DAY);

  if (sp.church) return <ChurchDetail churchId={sp.church} email={sa.email} isOwner={sa.role === "owner"} now={now} />;

  const [churches, lastByChurch, signIns7, signIns30, activeDays, activePeople, parts30, today] = await Promise.all([
    db.church.findMany({ where: LIVE_CHURCH, select: { id: true, name: true, createdAt: true, suspended: true, subscription: { select: { plan: true, status: true, renewsAt: true } }, _count: { select: { users: true } } } }),
    db.usageDay.groupBy({ by: ["churchId"], _max: { lastAt: true } }),
    db.usageDay.groupBy({ by: ["churchId"], where: { feature: "login", day: { gte: d7 } }, _sum: { count: true } }),
    db.usageDay.groupBy({ by: ["churchId"], where: { feature: "login", day: { gte: d30 } }, _sum: { count: true } }),
    db.usageDay.groupBy({ by: ["churchId", "day"], where: { day: { gte: d30 } } }),
    db.usageDay.groupBy({ by: ["churchId", "userId"], where: { day: { gte: d30 } } }),
    db.usageDay.groupBy({ by: ["churchId", "feature"], where: { day: { gte: d30 }, feature: { not: "login" } }, _sum: { count: true } }),
    db.usageDay.groupBy({ by: ["feature"], where: { day: { gte: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())) } }, _sum: { count: true } }),
  ]).catch(() => null) ?? [null, null, null, null, null, null, null, null];

  if (!churches || !lastByChurch) {
    return (
      <AdminShell email={sa.email} isOwner={sa.role === "owner"}>
        <div className="mx-auto max-w-3xl text-white">
          <h1 className="text-2xl font-bold">Usage</h1>
          <p className="mt-3 rounded-xl border border-amber-400/30 bg-amber-400/10 p-4 text-sm text-amber-100">
            The usage table is not set up yet. Run <code>sql/usage-tracking.sql</code> in the Supabase SQL editor, then refresh.
          </p>
        </div>
      </AdminShell>
    );
  }

  const last = new Map(lastByChurch.map((r) => [r.churchId, r._max.lastAt ?? null]));
  const s7 = new Map(signIns7!.map((r) => [r.churchId, r._sum.count ?? 0]));
  const s30 = new Map(signIns30!.map((r) => [r.churchId, r._sum.count ?? 0]));
  const days = new Map<string, number>();
  for (const r of activeDays!) days.set(r.churchId, (days.get(r.churchId) ?? 0) + 1);
  const people = new Map<string, number>();
  for (const r of activePeople!) people.set(r.churchId, (people.get(r.churchId) ?? 0) + 1);
  const parts = new Map<string, { f: string; n: number }[]>();
  for (const r of parts30!) {
    const list = parts.get(r.churchId) ?? [];
    list.push({ f: r.feature, n: r._sum.count ?? 0 });
    parts.set(r.churchId, list);
  }

  const rows = churches.map((c) => {
    const l = last.get(c.id) ?? null;
    return {
      id: c.id, name: c.name, joined: c.createdAt, suspended: c.suspended,
      plan: paidPlan(c.subscription ?? null, now), team: c._count.users,
      last: l, health: healthOf(l, now),
      signIns7: s7.get(c.id) ?? 0, signIns30: s30.get(c.id) ?? 0,
      days: days.get(c.id) ?? 0, people: people.get(c.id) ?? 0,
      parts: (parts.get(c.id) ?? []).sort((a, b) => b.n - a.n),
    };
  });

  const counts = { active: 0, slipping: 0, asleep: 0, none: 0 } as Record<Health, number>;
  for (const r of rows) counts[r.health]++;
  const q = (sp.q ?? "").trim().toLowerCase();
  const shown = rows
    .filter((r) => (!sp.plan || r.plan === sp.plan) && (!sp.health || r.health === sp.health) && (!q || r.name.toLowerCase().includes(q)))
    .sort((a, b) =>
      sp.sort === "name" ? a.name.localeCompare(b.name)
      : sp.sort === "least" ? (a.last?.getTime() ?? 0) - (b.last?.getTime() ?? 0)
      : sp.sort === "signins" ? b.signIns30 - a.signIns30
      : (b.last?.getTime() ?? 0) - (a.last?.getTime() ?? 0));
  const signInsToday = today!.find((t) => t.feature === "login")?._sum.count ?? 0;
  const topToday = today!.filter((t) => t.feature !== "login").sort((a, b) => (b._sum.count ?? 0) - (a._sum.count ?? 0)).slice(0, 6);
  const qs = (patch: Record<string, string | undefined>) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries({ q: sp.q, plan: sp.plan, health: sp.health, sort: sp.sort, ...patch })) if (v) p.set(k, v);
    const s = p.toString();
    return s ? `/admin/usage?${s}` : "/admin/usage";
  };
  const messageIds = shown.map((r) => r.id).join(",");

  return (
    <AdminShell email={sa.email} isOwner={sa.role === "owner"}>
      <ListedNote />
      <div className="mx-auto max-w-6xl text-white">
        <h1 className="text-2xl font-bold">Usage</h1>
        <p className="mt-1 text-sm text-white/50">
          Which churches are really using WorshipHQ. Counted from {TRACKING_FROM}: sign-ins, and each part of the app a person opens (once a day per part).
          Your own support visits and the demo are not counted.
        </p>

        <div className="mt-5 grid gap-3 sm:grid-cols-4">
          {(Object.keys(HEALTH) as Health[]).map((h) => (
            <Link key={h} href={qs({ health: sp.health === h ? undefined : h })} title={HEALTH[h].hint}
              className={`rounded-2xl border p-4 transition-colors ${sp.health === h ? "border-teal-400/60 bg-teal-400/10" : "border-white/10 bg-white/[0.03] hover:bg-white/[0.06]"}`}>
              <div className="text-3xl font-bold">{counts[h]}</div>
              <div className="mt-1 text-sm text-white/70">{HEALTH[h].label}</div>
              <div className="text-xs text-white/40">{HEALTH[h].hint}</div>
            </Link>
          ))}
        </div>

        <section className="mt-4 rounded-2xl border border-white/10 bg-white/[0.03] p-4 text-sm text-white/70">
          <b className="text-white">Today:</b> {signInsToday} sign-in{signInsToday === 1 ? "" : "s"}
          {topToday.length > 0 && <> · most opened: {topToday.map((t) => `${label(t.feature)} (${t._sum.count})`).join(", ")}</>}
        </section>

        <form className="mt-5 flex flex-wrap items-end gap-2">
          <input name="q" defaultValue={sp.q ?? ""} placeholder="Search churches" className={`${input} min-w-56 flex-1`} />
          <select name="plan" defaultValue={sp.plan ?? ""} className={input}>
            <option value="" className="text-black">All plans</option>
            {["free", "starter", "pro", "max"].map((p) => <option key={p} value={p} className="text-black capitalize">{p[0].toUpperCase() + p.slice(1)}</option>)}
          </select>
          <select name="health" defaultValue={sp.health ?? ""} className={input}>
            <option value="" className="text-black">Any activity</option>
            {(Object.keys(HEALTH) as Health[]).map((h) => <option key={h} value={h} className="text-black">{HEALTH[h].label}</option>)}
          </select>
          <select name="sort" defaultValue={sp.sort ?? ""} className={input}>
            <option value="" className="text-black">Most recently used first</option>
            <option value="least" className="text-black">Least recently used first</option>
            <option value="signins" className="text-black">Most sign-ins (30 days)</option>
            <option value="name" className="text-black">Name A to Z</option>
          </select>
          <button className="h-10 rounded-lg bg-teal-500 px-4 text-sm font-semibold hover:bg-teal-400">Show</button>
          {(sp.q || sp.plan || sp.health || sp.sort) && <Link href="/admin/usage" className="h-10 rounded-lg border border-white/10 px-4 text-sm leading-10 hover:bg-white/10">Clear</Link>}
        </form>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-sm text-white/60">
          <span>{shown.length} {shown.length === 1 ? "church" : "churches"}</span>
          {shown.length > 0 && (
            <Link href={`/admin/outreach?pick=${messageIds}`} className="rounded-lg border border-white/10 px-3 py-1.5 font-semibold text-white hover:bg-white/10">
              Message these {shown.length} in Outreach
            </Link>
          )}
        </div>

        <div className="mt-2 overflow-x-auto rounded-2xl border border-white/10">
          <table className="w-full min-w-[900px] text-sm">
            <thead className="bg-white/[0.03] text-left text-white/50">
              <tr>
                <th className="px-3 py-2">Church</th><th className="px-3 py-2">Plan</th><th className="px-3 py-2">Activity</th>
                <th className="px-3 py-2">Last used</th><th className="px-3 py-2">Sign-ins 7d / 30d</th><th className="px-3 py-2">Active days (30d)</th>
                <th className="px-3 py-2">Team active (30d)</th><th className="px-3 py-2">Most used (30d)</th>
              </tr>
            </thead>
            <tbody>
              {shown.length === 0 && <tr><td colSpan={8} className="px-3 py-6 text-center text-white/40">No churches match.</td></tr>}
              {shown.map((r) => (
                <tr key={r.id} className="border-t border-white/5 align-top">
                  <td className="px-3 py-2">
                    <Link href={`/admin/usage?church=${r.id}`} className="font-medium text-teal-300 hover:underline">{r.name}</Link>
                    {r.suspended && <span className="ml-1 text-xs text-red-300">(suspended)</span>}
                    <div className="text-xs text-white/40">Joined {fmt(r.joined)}</div>
                  </td>
                  <td className="px-3 py-2 capitalize">{r.plan}</td>
                  <td className="px-3 py-2"><span className={`rounded-full px-2 py-0.5 text-xs ${HEALTH[r.health].cls}`}>{HEALTH[r.health].label}</span></td>
                  <td className="px-3 py-2 text-white/70">{ago(r.last, now)}</td>
                  <td className="px-3 py-2 text-white/70">{r.signIns7} / {r.signIns30}</td>
                  <td className="px-3 py-2 text-white/70">{r.days}</td>
                  <td className="px-3 py-2 text-white/70">{r.people} of {r.team}</td>
                  <td className="px-3 py-2 text-xs text-white/60">{r.parts.length ? r.parts.slice(0, 4).map((p) => label(p.f)).join(", ") : "None"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </AdminShell>
  );
}

/** One church: each person on the team, and every part of the app the church has used. */
async function ChurchDetail({ churchId, email, isOwner, now }: { churchId: string; email: string; isOwner: boolean; now: Date }) {
  const d30 = new Date(now.getTime() - 30 * DAY);
  const [church, users, rows, partsAll] = await Promise.all([
    db.church.findUnique({ where: { id: churchId }, select: { name: true, subscription: { select: { plan: true, status: true, renewsAt: true } } } }),
    db.user.findMany({ where: { churchId }, select: { id: true, name: true, role: true, customRole: { select: { name: true } } }, orderBy: { createdAt: "asc" } }),
    db.usageDay.findMany({ where: { churchId, day: { gte: d30 } }, select: { userId: true, day: true, feature: true, count: true, device: true, lastAt: true } }),
    db.usageDay.groupBy({ by: ["feature"], where: { churchId }, _max: { lastAt: true }, _sum: { count: true } }),
  ]);
  const lastLogins = await db.usageDay.groupBy({ by: ["userId"], where: { churchId, feature: "login" }, _max: { lastAt: true } });
  const lastAny = await db.usageDay.groupBy({ by: ["userId"], where: { churchId }, _max: { lastAt: true } });
  const loginAt = new Map(lastLogins.map((r) => [r.userId, r._max.lastAt]));
  const anyAt = new Map(lastAny.map((r) => [r.userId, r._max.lastAt]));

  const per = new Map<string, { signIns: number; days: Set<string>; parts: Map<string, number>; phone: number; computer: number }>();
  for (const r of rows) {
    const p = per.get(r.userId) ?? { signIns: 0, days: new Set<string>(), parts: new Map<string, number>(), phone: 0, computer: 0 };
    p.days.add(r.day.toISOString().slice(0, 10));
    if (r.feature === "login") p.signIns += r.count;
    else p.parts.set(r.feature, (p.parts.get(r.feature) ?? 0) + r.count);
    if (r.device === "phone") p.phone++;
    if (r.device === "computer") p.computer++;
    per.set(r.userId, p);
  }
  const people = users
    .map((u) => ({ ...u, stats: per.get(u.id), loginAt: loginAt.get(u.id) ?? null, anyAt: anyAt.get(u.id) ?? null }))
    .sort((a, b) => (b.anyAt?.getTime() ?? 0) - (a.anyAt?.getTime() ?? 0));
  const usedParts = partsAll.filter((p) => p.feature !== "login").sort((a, b) => (b._max.lastAt?.getTime() ?? 0) - (a._max.lastAt?.getTime() ?? 0));
  const unused = Object.keys(USAGE_LABELS).filter((f) => f !== "login" && !usedParts.some((p) => p.feature === f));

  return (
    <AdminShell email={email} isOwner={isOwner}>
      <div className="mx-auto max-w-5xl text-white">
        <Link href="/admin/usage" className="text-sm text-teal-300 hover:underline">Back to the list</Link>
        <h1 className="mt-2 text-2xl font-bold">{church?.name ?? "Church"}</h1>
        <p className="mt-1 text-sm capitalize text-white/50">{paidPlan(church?.subscription ?? null, now)} plan · counted from {TRACKING_FROM}</p>

        <section className="mt-6 rounded-2xl border border-white/10 bg-white/[0.03] p-5">
          <h2 className="font-semibold">The team</h2>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[760px] text-sm">
              <thead className="text-left text-white/50"><tr>
                <th className="py-1.5 pr-3">Person</th><th className="py-1.5 pr-3">Last sign-in</th><th className="py-1.5 pr-3">Last used</th>
                <th className="py-1.5 pr-3">Sign-ins (30d)</th><th className="py-1.5 pr-3">Active days (30d)</th><th className="py-1.5 pr-3">On</th><th className="py-1.5">Used (30d)</th>
              </tr></thead>
              <tbody>
                {people.map((u) => {
                  const s = u.stats;
                  const on = !s ? "" : s.phone && s.computer ? "Phone and computer" : s.phone ? "Phone" : s.computer ? "Computer" : "";
                  return (
                    <tr key={u.id} className="border-t border-white/5 align-top">
                      <td className="py-1.5 pr-3">{u.name}<div className="text-xs text-white/40">{u.customRole?.name ?? (u.role === "Owner" ? "Main Admin" : u.role)}</div></td>
                      <td className="py-1.5 pr-3 text-white/70">{ago(u.loginAt, now)}</td>
                      <td className="py-1.5 pr-3 text-white/70">{ago(u.anyAt, now)}</td>
                      <td className="py-1.5 pr-3 text-white/70">{s?.signIns ?? 0}</td>
                      <td className="py-1.5 pr-3 text-white/70">{s?.days.size ?? 0}</td>
                      <td className="py-1.5 pr-3 text-white/70">{on || "-"}</td>
                      <td className="py-1.5 text-xs text-white/60">{s && s.parts.size ? [...s.parts].sort((a, b) => b[1] - a[1]).map(([f]) => label(f)).join(", ") : "None"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>

        <section className="mt-6 rounded-2xl border border-white/10 bg-white/[0.03] p-5">
          <h2 className="font-semibold">Parts of WorshipHQ used</h2>
          {usedParts.length === 0 ? <p className="mt-2 text-sm text-white/40">Nothing yet.</p> : (
            <div className="mt-3 flex flex-wrap gap-2">
              {usedParts.map((p) => (
                <span key={p.feature} className="rounded-lg border border-white/10 bg-white/5 px-3 py-1 text-sm">
                  <b>{label(p.feature)}</b> <span className="text-white/60">· {ago(p._max.lastAt, now).toLowerCase()} · {p._sum.count} visit{p._sum.count === 1 ? "" : "s"}</span>
                </span>
              ))}
            </div>
          )}
          {unused.length > 0 && (
            <p className="mt-4 text-xs text-white/50"><b className="text-white/70">Not opened yet:</b> {unused.map(label).join(", ")}</p>
          )}
        </section>
      </div>
    </AdminShell>
  );
}
