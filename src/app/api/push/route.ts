import { getSession } from "@/lib/auth";
import { saveDevice } from "@/lib/notify/push-device";

/** The service worker calls this when the browser replaces its push address by itself. */
export async function POST(req: Request) {
  const session = await getSession();
  if (!session) return new Response("Sign in first", { status: 401 });
  const body = await req.json().catch(() => null);
  const ok = body ? await saveDevice(session, body) : false;
  return Response.json({ ok }, { status: ok ? 200 : 400 });
}
