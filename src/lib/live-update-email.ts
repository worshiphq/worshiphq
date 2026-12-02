import "server-only";
import { db } from "@/lib/db";
import { LIVE_CHURCH } from "@/lib/live-church";
import { latestRelease, newer } from "@/lib/live-release";

export type UpdateRecipient = {
  churchId: string;
  church: string;
  userId: string;
  email: string;
  version: string; // the version that church is on now ("Not known yet" when it never reported one)
};

export type UpdateAudience = {
  latest: string | null;    // the newest published version
  notes: string;            // its release notes
  recipients: UpdateRecipient[];
  noEmail: number;          // churches behind the latest but with no reachable owner/admin email
  upToDate: number;         // Live churches already on the latest
  unknown: number;          // Live churches that have never reported a version (counted as behind)
};

/** Churches whose WorshipHQ Live is behind the latest published version, with one owner/admin email each to write to. */
export async function updateAudience(): Promise<UpdateAudience> {
  const latest = await latestRelease(false);
  if (!latest) return { latest: null, notes: "", recipients: [], noEmail: 0, upToDate: 0, unknown: 0 };
  const latestVer = latest.version;

  const devices = await db.mediaDevice.findMany({ select: { churchId: true, appVersion: true } });
  // The newest version across each church's computers.
  const best = new Map<string, string | null>();
  for (const d of devices) {
    if (!best.has(d.churchId)) { best.set(d.churchId, d.appVersion ?? null); continue; }
    const cur = best.get(d.churchId) ?? null;
    if (d.appVersion && (cur === null || newer(d.appVersion, cur))) best.set(d.churchId, d.appVersion);
  }

  const behind: { churchId: string; version: string }[] = [];
  let upToDate = 0;
  let unknown = 0;
  for (const [churchId, ver] of best) {
    if (!ver) { unknown++; behind.push({ churchId, version: "Not known yet" }); continue; }
    if (newer(latestVer, ver)) behind.push({ churchId, version: ver });
    else upToDate++;
  }

  const churches = await db.church.findMany({
    where: { id: { in: behind.map((b) => b.churchId) }, ...LIVE_CHURCH },
    select: {
      id: true,
      name: true,
      users: { where: { role: { in: ["Owner", "Admin"] } }, orderBy: { createdAt: "asc" }, select: { id: true, email: true, role: true } },
    },
  });
  const optedOut = new Set((await db.emailOptOut.findMany({ select: { email: true } })).map((r) => r.email));
  const versionOf = new Map(behind.map((b) => [b.churchId, b.version]));

  const recipients: UpdateRecipient[] = [];
  let noEmail = 0;
  for (const c of churches) {
    const to = [...c.users]
      .sort((a, b) => (a.role === "Owner" ? 0 : 1) - (b.role === "Owner" ? 0 : 1))
      .find((u) => u.email && !optedOut.has(u.email));
    if (!to) { noEmail++; continue; }
    recipients.push({ churchId: c.id, church: c.name, userId: to.id, email: to.email, version: versionOf.get(c.id) ?? "" });
  }
  recipients.sort((a, b) => a.church.localeCompare(b.church));

  return { latest: latestVer, notes: latest.notes ?? "", recipients, noEmail, upToDate, unknown };
}
