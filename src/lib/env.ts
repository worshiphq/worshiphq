/**
 * Typed, validated environment loader for WorshipHQ.
 *
 * Philosophy: the app must run fully with ZERO real keys. Every integration is
 * optional - when its key is missing, the related feature drops into a safe
 * "demo/stub" mode (SMS/email/push log to console, payments use test mode, AI
 * returns canned responses). Only a tiny core is ever required.
 *
 * Required vars are validated at startup with clear errors. Optional vars are
 * coerced and exposed through `env`, plus a `features` map of booleans so the UI
 * can show which integrations are live.
 */
import { z } from "zod";

// Treat empty strings (common in shells/CI) as "absent" so optional integrations
// cleanly fall back to stub mode instead of failing validation.
const str = z.preprocess(
  (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
  z.string().trim().min(1).optional(),
);

const schema = z.object({
  // ── APP ──────────────────────────────────────────────
  NEXT_PUBLIC_APP_NAME: z.string().default("WorshipHQ"),
  NEXT_PUBLIC_APP_URL: z.string().url().default("http://localhost:3000"),
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),

  // ── DATABASE ─────────────────────────────────────────
  DATABASE_URL: str, // optional in stub mode (seeded demo data is used instead)
  DIRECT_URL: str,

  // ── AUTH ─────────────────────────────────────────────
  NEXTAUTH_URL: str,
  NEXTAUTH_SECRET: str,
  GOOGLE_CLIENT_ID: str,
  GOOGLE_CLIENT_SECRET: str,

  // ── GROWTH ANALYTICS (SuperAdmin > Growth) ───────────
  /** Google Analytics 4 measurement ID (G-XXXXXXX). Public: it goes into the marketing pages. */
  NEXT_PUBLIC_GA_ID: str,
  /** The GA4 property number (Admin > Property details), for reading reports. */
  GA4_PROPERTY_ID: str,
  /** The service account's JSON key (raw JSON or base64), read-only access to GA4 and Search Console. */
  GOOGLE_SERVICE_ACCOUNT_JSON: str,
  /** Search Console property. Defaults to the Domain property sc-domain:worshiphq.app. */
  GSC_SITE: str,

  // ── PAYMENTS (Paystack / GHS Mobile Money) ───────────
  PAYSTACK_SECRET_KEY: str,
  NEXT_PUBLIC_PAYSTACK_PUBLIC_KEY: str,
  PAYSTACK_WEBHOOK_SECRET: str,
  PAYSTACK_CALLBACK_URL: str,
  // Currency the Paystack merchant settles in (charges are always sent in this).
  PAYSTACK_CURRENCY: z.string().default("GHS"),

  // ── SMS (Ghana providers) ────────────────────────────
  SMS_PROVIDER: z.enum(["arkesel", "hubtel", "nalo", "mnotify", "twilio"]).default("arkesel"),
  ARKESEL_API_KEY: str,
  ARKESEL_SENDER_ID: z.string().default("WorshipHQ"),
  HUBTEL_CLIENT_ID: str,
  HUBTEL_CLIENT_SECRET: str,
  HUBTEL_SENDER_ID: z.string().default("WorshipHQs"),
  NALO_AUTH_KEY: str, // Nalo Solutions API key (or set NALO_USERNAME + NALO_PASSWORD instead)
  NALO_USERNAME: str,
  NALO_PASSWORD: str,
  NALO_SENDER_ID: z.string().default("WorshipHQ"),
  // Africa's Talking (Africa outside Ghana). Username "sandbox" uses their test system. The sender name is
  // optional: left empty, Africa's Talking sends from its own default name until ours is registered.
  AFRICASTALKING_USERNAME: str,
  AFRICASTALKING_API_KEY: str,
  AFRICASTALKING_SENDER_ID: z.string().default(""),
  MNOTIFY_API_KEY: str,
  MNOTIFY_SENDER_ID: z.string().default("WorshipHQ"),
  TWILIO_ACCOUNT_SID: str,
  TWILIO_AUTH_TOKEN: str,
  TWILIO_PHONE_NUMBER: str,
  // Shared Hubtel account with HostHub (camp-registry) - after every real
  // Hubtel send we report usage so HostHub's balance tracker stays accurate.
  HUBTEL_USAGE_SECRET: str,
  // Hubtel Online Checkout (receiving payments into our own collection account) - a Paystack backup.
  HUBTEL_POS_API_ID: str,
  HUBTEL_POS_API_KEY: str,
  HUBTEL_MERCHANT_ACCOUNT: str, // Collection Account Number, e.g. "2039265"
  // Hubtel's Online Checkout callbacks come from here (Hubtel callback reference). Several may be listed, comma separated.
  HUBTEL_CALLBACK_IP: z.string().default("108.129.40.25"),
  // An HTTP proxy with a fixed IP that Hubtel has allowlisted (e.g. http://user:pass@host:port). Without it, Hubtel's
  // mandatory status check cannot be reached from Netlify or Vercel.
  HUBTEL_PROXY_URL: str,

  // ── EMAIL ────────────────────────────────────────────
  EMAIL_PROVIDER: z.enum(["resend", "sendgrid", "smtp"]).default("resend"),
  EMAIL_FROM: z.string().default("no-reply@worshiphq.org"),
  RESEND_API_KEY: str,
  SENDGRID_API_KEY: str,
  SMTP_HOST: str,
  SMTP_PORT: z.coerce.number().default(587),
  SMTP_USER: str,
  SMTP_PASSWORD: str,
  // Brevo's own API (more than SMTP: it can report how many emails the plan has left today, so a full Brevo is
  // skipped before it refuses). Create it in Brevo: SMTP & API, then API keys. Different from the SMTP password.
  BREVO_API_KEY: str,
  // Last-resort sender: a Gmail account with 2-step verification and an App Password (Google Account, Security,
  // App passwords). Gmail sends as this address, so replies still go to the usual reply-to.
  GMAIL_USER: str,
  GMAIL_APP_PASSWORD: str,
  // Optional order of providers to try, comma separated: brevo, smtp, resend, gmail. Default: brevo,smtp,resend,gmail.
  EMAIL_CHAIN: str,
  // Brevo's emails per day on our plan (free = 300). Over SMTP Brevo accepts emails past the limit and then quietly
  // holds them, so the app counts its own Brevo sends and moves on to the next sender once this many went today.
  BREVO_DAILY_LIMIT: z.coerce.number().default(300),
  // Resend's daily limit on the plan in use (free plan: 100 a day). Counted by us like Brevo's.
  RESEND_DAILY_LIMIT: z.coerce.number().default(100),

  // ── PUSH (Web Push / VAPID) ──────────────────────────
  NEXT_PUBLIC_VAPID_PUBLIC_KEY: str,
  VAPID_PRIVATE_KEY: str,
  VAPID_SUBJECT: z.string().default("mailto:admin@worshiphq.org"),

  // ── STORAGE ──────────────────────────────────────────
  STORAGE_PROVIDER: z.enum(["cloudinary", "s3", "uploadthing", "supabase"]).default("cloudinary"),
  CLOUDINARY_CLOUD_NAME: str,
  CLOUDINARY_API_KEY: str,
  CLOUDINARY_API_SECRET: str,
  // Supabase Storage (images move out of the DB into a bucket → tiny egress).
  // Kept as a fallback - R2 below is now the preferred target (no egress fees).
  SUPABASE_URL: str,
  SUPABASE_SERVICE_ROLE_KEY: str,
  SUPABASE_STORAGE_BUCKET: z.string().default("church-media"),
  // Cloudflare R2 - preferred image storage. No egress fees, so no repeat of
  // the Supabase quota outage. Public URL is a custom domain bound to the bucket.
  R2_ACCOUNT_ID: str,
  R2_ACCESS_KEY_ID: str,
  R2_SECRET_ACCESS_KEY: str,
  R2_BUCKET: z.string().default("worshiphq-media"),
  R2_PUBLIC_URL: str,
  // AES-256 key (base64, 32 bytes) that encrypts church backups before they go to R2.
  BACKUP_ENCRYPTION_KEY: str,

  // ── MAPS ─────────────────────────────────────────────
  NEXT_PUBLIC_GOOGLE_MAPS_API_KEY: str,
  NEXT_PUBLIC_MAPBOX_TOKEN: str,

  // ── JOBS ─────────────────────────────────────────────
  CRON_SECRET: str,

  // ── AI ───────────────────────────────────────────────
  ANTHROPIC_API_KEY: str,
  /** Khaya (GhanaNLP) speech recognition for Twi in WorshipHQ Live. */
  KHAYA_API_KEY: str,
  /** Groq: runs WorshipHQ Live's AI helper (and, later, online listening). */
  GROQ_API_KEY: str,
  /** Signs WorshipHQ Live licences (Ed25519, PKCS8 DER in base64). The app holds the matching public key. */
  MEDIA_LICENCE_PRIVATE_KEY: str,
  OPENAI_API_KEY: str,

  // ── STOCK IMAGES ─────────────────────────────────────
  UNSPLASH_ACCESS_KEY: str,

  // ── SUPERADMIN (platform owner) ──────────────────────
  SUPERADMIN_EMAIL: z.string().default("worshiphqapp@gmail.com"),
  SUPERADMIN_PASSWORD: str, // plain; when unset, superadmin login is disabled in prod
  /** Where the SuperAdmin's text codes go. Set it in Vercel so it cannot be changed from inside the app. Falls back to the alert / company phone. */
  SUPERADMIN_PHONE: str,
  /** Where locked-out people are told to write. Falls back to SUPERADMIN_EMAIL. Never a phone number. */
  SUPPORT_EMAIL: str,
  /** Emergency switch: set to "off" in Vercel to skip the sign-in code if email and SMS are both down. Leave unset normally. */
  SUPERADMIN_2FA: str,
});

function loadEnv() {
  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `  • ${i.path.join(".")}: ${i.message}`)
      .join("\n");
    // Only the tiny core is required; everything else is optional, so this should
    // rarely fire. When it does, fail loudly with an actionable message.
    throw new Error(
      `\n❌ Invalid environment variables:\n${issues}\n\nSee .env.example for the full list.\n`,
    );
  }
  return parsed.data;
}

export const env = loadEnv();

/** Which integrations are live (a real key is present) vs. running in stub mode. */
export const features = {
  database: !!env.DATABASE_URL,
  auth: !!env.NEXTAUTH_SECRET,
  googleAuth: !!(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET),
  googleData: !!env.GOOGLE_SERVICE_ACCOUNT_JSON,
  payments: !!env.PAYSTACK_SECRET_KEY,
  hubtelPay: !!(env.HUBTEL_POS_API_ID && env.HUBTEL_POS_API_KEY && env.HUBTEL_MERCHANT_ACCOUNT),
  sms:
    (env.SMS_PROVIDER === "arkesel" && !!env.ARKESEL_API_KEY) ||
    (env.SMS_PROVIDER === "hubtel" && !!(env.HUBTEL_CLIENT_ID && env.HUBTEL_CLIENT_SECRET)) ||
    (env.SMS_PROVIDER === "nalo" && !!(env.NALO_AUTH_KEY || (env.NALO_USERNAME && env.NALO_PASSWORD))) ||
    (env.SMS_PROVIDER === "mnotify" && !!env.MNOTIFY_API_KEY) ||
    (env.SMS_PROVIDER === "twilio" && !!(env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN)),
  // Email is live when ANY sender in the chain is set up (see lib/integrations/email.ts).
  email:
    !!env.BREVO_API_KEY ||
    !!(env.SMTP_HOST && env.SMTP_USER) ||
    !!env.RESEND_API_KEY ||
    !!(env.GMAIL_USER && env.GMAIL_APP_PASSWORD),
  push: !!(env.NEXT_PUBLIC_VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY),
  storage:
    (env.STORAGE_PROVIDER === "cloudinary" && !!env.CLOUDINARY_CLOUD_NAME) ||
    (env.STORAGE_PROVIDER === "s3") ||
    (env.STORAGE_PROVIDER === "uploadthing"),
  maps: !!(env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY || env.NEXT_PUBLIC_MAPBOX_TOKEN),
  ai: !!(env.ANTHROPIC_API_KEY || env.OPENAI_API_KEY),
} as const;

export type Features = typeof features;
