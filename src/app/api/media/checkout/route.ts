import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { MEDIA_CORS, verifyMediaToken } from "@/lib/media-license";
import { mediaQuote, type MediaInterval } from "@/lib/media-billing";
import { initializePayment, newPaymentReference } from "@/lib/integrations/paystack";
import { getPlatformConfig } from "@/lib/data/platform-config";
import { liveFreeForAll } from "@/lib/promotions";
import { SUPPORT_AMOUNTS_GHS, SUPPORT_MIN_GHS, SUPPORT_MAX_GHS, isSupportAmount } from "@/lib/media-support";

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: MEDIA_CORS });
}

const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { ...MEDIA_CORS, "Cache-Control": "no-store" } });

/** The prices this church pays for WorshipHQ Live (dollars and cedis). */
export async function GET(req: Request) {
  const auth = await verifyMediaToken(req.headers.get("authorization"));
  if (!auth) return json({ error: "Please sign in again.", code: "signed_out" }, 401);
  const [monthly, yearly] = await Promise.all([mediaQuote(auth.cid, "monthly"), mediaQuote(auth.cid, "yearly")]);
  const promotions = (await getPlatformConfig()).promotions;
  return json({ monthly, yearly, free: liveFreeForAll(promotions), supportAmounts: [...SUPPORT_AMOUNTS_GHS], supportMin: SUPPORT_MIN_GHS });
}

/** Start paying for WorshipHQ Live. Body: { interval }. Returns the Paystack page to open in the browser. */
export async function POST(req: Request) {
  try {
    const auth = await verifyMediaToken(req.headers.get("authorization"));
    if (!auth) return json({ error: "Please sign in again.", code: "signed_out" }, 401);
    const b = await req.json().catch(() => ({}));
    const interval: MediaInterval = b.interval === "yearly" ? "yearly" : "monthly";

    const user = await db.user.findUnique({ where: { id: auth.uid }, select: { email: true } });
    if (!user?.email) return json({ error: "Add an email address to your WorshipHQ account first (Paystack sends the receipt there)." }, 400);

    const cfg = await getPlatformConfig();
    const free = liveFreeForAll(cfg.promotions);

    // Support gift: only while Live is free, a whole number of cedis in range. It buys no time, it makes the church a supporter.
    if (b.support !== undefined) {
      if (!free) return json({ error: "Support gifts are only open while WorshipHQ Live is free.", code: "not_free" }, 400);
      const ghs = Number(b.support);
      if (!isSupportAmount(ghs)) return json({ error: `Please give a whole number of cedis, from GHS ${SUPPORT_MIN_GHS} to GHS ${SUPPORT_MAX_GHS.toLocaleString()}.`, code: "bad_amount" }, 400);
      const rate = cfg.usdToGhsRate || 0;
      const usd = rate ? Math.round((ghs / rate) * 100) / 100 : 0;
      const reference = newPaymentReference();
      const appUrl = env.NEXT_PUBLIC_APP_URL.replace(/\/$/, "");
      const init = await initializePayment({
        email: user.email,
        amount: ghs,
        currency: "GHS",
        reference,
        metadata: { kind: "support", churchId: auth.cid, usd, rate },
        callbackUrl: `${appUrl}/media/paid`,
        stubReturnUrl: `${appUrl}/media/paid?reference=${reference}`,
      });
      if (!init.ok || !init.authorizationUrl) return json({ error: init.error ?? "Paystack didn't answer. Please try again." }, 502);
      return json({ url: init.authorizationUrl, reference, amountGhs: ghs, usd });
    }

    // Otherwise, while Live is free there is nothing to buy: stop the Buy button taking money.
    if (free) return json({ error: "WorshipHQ Live is free for every church right now, so there is nothing to buy. You can support it instead.", code: "free" }, 400);

    const q = await mediaQuote(auth.cid, interval);
    if ("included" in q && q.included) return json({ error: "Your church's Max plan already includes WorshipHQ Live. Sign out and in again to refresh it.", code: "included" }, 400);
    if (!(q.ghs > 0)) return json({ error: "Payments are not set up yet. Please contact WorshipHQ." }, 503);

    const reference = newPaymentReference();
    const appUrl = env.NEXT_PUBLIC_APP_URL.replace(/\/$/, "");
    const init = await initializePayment({
      email: user.email,
      amount: q.ghs,
      currency: "GHS",
      reference,
      metadata: { kind: "media", churchId: auth.cid, interval, usd: q.usd, rate: q.rate },
      callbackUrl: `${appUrl}/media/paid`,
      stubReturnUrl: `${appUrl}/media/paid?reference=${reference}`,
    });
    if (!init.ok || !init.authorizationUrl) return json({ error: init.error ?? "Paystack didn't answer. Please try again." }, 502);
    return json({ url: init.authorizationUrl, reference, amountGhs: q.ghs, usd: q.usd });
  } catch (e) {
    console.error("[media/checkout]", e);
    return json({ error: "Something went wrong. Please try again." }, 500);
  }
}
