import type { NextRequest } from "next/server";
import { env } from "@/lib/env";
import { reconcileHubtelPayments } from "@/lib/billing/hubtel-reconcile";

export const dynamic = "force-dynamic";

/**
 * Hubtel's required check of payments that have no final answer after 5 minutes. Light enough to run every few
 * minutes: with nothing open it is one query. Called by the Supabase pinger with ?secret=, or with a Bearer token.
 */
export async function GET(request: NextRequest) {
  const secret = env.CRON_SECRET;
  const given = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? new URL(request.url).searchParams.get("secret");
  if (!secret || given !== secret) return new Response("Unauthorized", { status: 401 });
  const summary = await reconcileHubtelPayments({ budgetMs: 20_000 }).catch((e) => ({ error: (e as Error).message }));
  return Response.json({ ok: true, ...summary });
}
