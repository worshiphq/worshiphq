import { db } from "@/lib/db";
import { verifyMediaToken } from "@/lib/media-license";

/** Counts one WorshipHQ Live installer handed out. Never gets in the way of the download. */
export async function countDownload(kind: "website" | "update", version: string): Promise<void> {
  await db.mediaDownload.create({ data: { kind, version: version.slice(0, 20) } }).catch((e) => console.error("[live-stats]", e));
}

/** Remembers which version a signed-in computer runs (it says so every time it looks for updates). */
export async function noteAppVersion(req: Request, version: string | null): Promise<void> {
  if (!version || !/^\d{1,3}\.\d{1,4}\.\d{1,5}$/.test(version)) return;
  try {
    const auth = await verifyMediaToken(req.headers.get("authorization"));
    if (!auth) return;
    await db.mediaDevice.updateMany({ where: { churchId: auth.cid, deviceId: auth.did }, data: { appVersion: version, lastSeenAt: new Date() } });
  } catch (e) {
    console.error("[live-stats]", e);
  }
}
