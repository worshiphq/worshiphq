import { getSession } from "@/lib/auth";
import { recordUsage } from "@/lib/usage";
import { USAGE_LABELS } from "@/lib/usage-features";

/** The app tells us, at most once a day per part, that someone opened it. SuperAdmin support and the demo are not counted. */
export async function POST(req: Request) {
  const session = await getSession();
  if (!session || session.isDemo || session.impersonating) return new Response(null, { status: 204 });
  const body = (await req.json().catch(() => null)) as { feature?: unknown; device?: unknown } | null;
  const feature = typeof body?.feature === "string" ? body.feature : "";
  if (!Object.hasOwn(USAGE_LABELS, feature) || feature === "login") return new Response(null, { status: 204 });
  await recordUsage({ churchId: session.churchId, userId: session.userId, feature, device: typeof body?.device === "string" ? body.device : null });
  return new Response(null, { status: 204 });
}
