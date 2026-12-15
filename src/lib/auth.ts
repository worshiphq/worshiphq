import "server-only";
import { normalisePhone } from "@/lib/phone";
import { cache } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { type Session, can, ROLE_PERMISSIONS, ALL_MODULES, hasSection, canManage } from "@/lib/permissions";
import { authSecret, safeEqual, signToken, readToken } from "@/lib/auth/tokens";
import { resolveAccess } from "@/lib/access-resolve";
import { commsTrialOf, featureForSection, planHasFeature, ALL_FEATURES, ALWAYS_ON_FEATURES, FEATURE_LABELS, getMinimumPlan, type PlanId } from "@/lib/plan-gate";

export type { Session };
export { can, ROLE_PERMISSIONS };

const COOKIE = "whq_session";
const USER_SESSION_MS = 30 * 24 * 60 * 60 * 1000;
// The owner stays signed in for 30 days: they live in /admin and the money app on their phone, and a
// twice-a-day sign-out there is friction without a security gain - the cookie already dies the moment
// their password is reset (the epoch check), and entering a church still needs its own consent flow.
// Extra admins (the partner) keep the short session, because their sessions are not the owner's to extend.
const SUPERADMIN_OWNER_SESSION_MS = 30 * 24 * 60 * 60 * 1000;
const SUPERADMIN_ADMIN_SESSION_MS = 12 * 60 * 60 * 1000;

// ── Signed-cookie helpers (HMAC so the payload can't be tampered) ──
// - { uid, sv }        → a normal church user (sv = the user's sessionVersion when they signed in)
// - { demo }           → the read-only demo church
// - { sa }             → the platform SuperAdmin (uses the /admin area)
// - { sa, ghost }      → SuperAdmin impersonating a church (ghost = churchId)
// Every new cookie also carries exp. Cookies from before exp existed stay valid for users and the demo only.
type Payload =
  | { uid: string; sv: number }
  | { demo: true }
  | { sa: true; ghost?: string; until?: number; rid?: string; se?: number; sid?: string };

function sign(payload: Payload, ttlMs: number): string {
  const body = Buffer.from(JSON.stringify({ ...payload, exp: Date.now() + ttlMs })).toString("base64url");
  const mac = crypto.createHmac("sha256", authSecret()).update(body).digest("base64url");
  return `${body}.${mac}`;
}

function verify(token: string): Payload | null {
  const [body, mac] = token.split(".");
  if (!body || !mac) return null;
  const expected = crypto.createHmac("sha256", authSecret()).update(body).digest("base64url");
  if (!safeEqual(mac, expected)) return null;
  let p: Record<string, unknown>;
  try {
    p = JSON.parse(Buffer.from(body, "base64url").toString());
  } catch {
    return null;
  }
  if (!p || typeof p !== "object") return null;
  // Only web-session shapes. Anything carrying another token's fields (a desktop login, a plan stamp,
  // a login challenge) is refused, so it can never be replayed as a browser session.
  if ("cid" in p || "lc" in p || "rp" in p || "plan" in p || "sal" in p || "sar" in p) return null;
  if (typeof p.exp === "number" && p.exp < Date.now()) return null;
  if (p.demo === true) return { demo: true };
  if (p.sa === true) {
    if (typeof p.exp !== "number") return null; // SuperAdmin cookies must expire
    return {
      sa: true,
      ghost: typeof p.ghost === "string" ? p.ghost : undefined,
      until: typeof p.until === "number" ? p.until : undefined,
      rid: typeof p.rid === "string" ? p.rid : undefined,
      se: typeof p.se === "number" ? p.se : undefined,
      sid: typeof p.sid === "string" ? p.sid : undefined,
    };
  }
  if (typeof p.uid === "string" && p.uid) return { uid: p.uid, sv: typeof p.sv === "number" ? p.sv : 0 };
  return null;
}

// ── Login challenge (interstitial between password and the 2FA code) ──
// A short-lived signed token that proves "the password was verified for this
// user" while they choose a channel and enter the code. No DB row needed.
const LOGIN_CHALLENGE_COOKIE = "whq_login_challenge";
const LOGIN_CHALLENGE_TTL = 15 * 60 * 1000;

export function mintLoginChallenge(userId: string): string {
  return signToken("login-challenge", { lc: userId }, LOGIN_CHALLENGE_TTL);
}

function readLoginChallenge(token: string | undefined): string | null {
  const data = readToken<{ lc?: string }>("login-challenge", token);
  return typeof data?.lc === "string" ? data.lc : null;
}

// ── Password reset (after the emailed or texted code is confirmed) ──
// Signed, short-lived and bound to the user's sessionVersion, which the reset itself bumps,
// so a reset token works exactly once.
const RESET_COOKIE = "whq_reset_token";
const RESET_TTL = 15 * 60 * 1000;

export async function mintResetToken(userId: string) {
  const user = await db.user.findUnique({ where: { id: userId }, select: { sessionVersion: true } });
  if (!user) return;
  const store = await cookies();
  store.set(RESET_COOKIE, signToken("reset", { rp: userId, sv: user.sessionVersion }, RESET_TTL), {
    httpOnly: true, sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/", maxAge: RESET_TTL / 1000,
  });
}

/** The user a confirmed reset code belongs to, or null if the token is missing, expired or already used. */
export async function readResetToken(): Promise<string | null> {
  const store = await cookies();
  const data = readToken<{ rp?: string; sv?: number }>("reset", store.get(RESET_COOKIE)?.value);
  if (typeof data?.rp !== "string") return null;
  const user = await db.user.findUnique({ where: { id: data.rp }, select: { sessionVersion: true } });
  if (!user || user.sessionVersion !== data.sv) return null;
  return data.rp;
}

export async function clearResetToken() {
  const store = await cookies();
  store.delete(RESET_COOKIE);
}

/** Sign the user out of every browser and device: their existing sessions stop working. */
export async function revokeUserSessions(userId: string) {
  await (await import("@/lib/notify/push")).forgetDevices(userId);
  await db.user.update({ where: { id: userId }, data: { sessionVersion: { increment: 1 } } });
}

/** userId of the pending login (password verified, code not yet confirmed), or null. */
export async function getLoginChallengeUserId(): Promise<string | null> {
  const store = await cookies();
  return readLoginChallenge(store.get(LOGIN_CHALLENGE_COOKIE)?.value);
}

const maskEmail = (email: string) => {
  const [u, d] = email.split("@");
  return d ? `${u.slice(0, 1)}${"•".repeat(Math.max(1, u.length - 1))}@${d}` : email;
};
const maskPhone = (phone: string) => (phone.length <= 4 ? phone : `•••• ${phone.slice(-4)}`);

/** The channels a pending login may receive its code on (masked for display). */
export async function getLoginChoices(): Promise<{ email: string; phone: string | null } | null> {
  const uid = await getLoginChallengeUserId();
  if (!uid) return null;
  const user = await db.user.findUnique({ where: { id: uid }, select: { email: true, phone: true, phoneVerified: true } });
  if (!user) return null;
  return {
    email: maskEmail(user.email),
    // Codes are only texted inside Ghana, so a phone elsewhere is not offered.
    phone: user.phoneVerified && user.phone && normalisePhone(user.phone).startsWith("233") ? maskPhone(user.phone) : null,
  };
}

export { LOGIN_CHALLENGE_COOKIE };

async function setCookie(payload: Payload) {
  // `sid` is only set for an extra admin, so its absence on a SuperAdmin cookie means the owner.
  const ttl = "sa" in payload
    ? (payload.sid ? SUPERADMIN_ADMIN_SESSION_MS : SUPERADMIN_OWNER_SESSION_MS)
    : USER_SESSION_MS;
  // A SuperAdmin cookie remembers which password generation it was made under, so a reset signs the old ones out.
  if ("sa" in payload && payload.se === undefined) {
    const { getSaSecurity } = await import("@/lib/superadmin-security");
    payload = { ...payload, se: (await getSaSecurity()).epoch };
  }
  const store = await cookies();
  store.set(COOKIE, sign(payload, ttl), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: ttl / 1000,
  });
}

// ── Password hashing ──
export const hashPassword = (pw: string) => bcrypt.hash(pw, 10);
export const verifyPassword = (pw: string, hash: string) => bcrypt.compare(pw, hash);

// ── Session lifecycle ──
export async function startUserSession(userId: string, opts: { signIn?: boolean } = {}) {
  const user = await db.user.findUnique({ where: { id: userId }, select: { sessionVersion: true } });
  await setCookie({ uid: userId, sv: user?.sessionVersion ?? 0 });
  // SuperAdmin › Usage counts it as a sign-in (not when a password change just re-issues the cookie).
  if (opts.signIn !== false) await import("@/lib/usage").then((m) => m.recordSignIn(userId)).catch(() => {});
}
export async function startDemoSession() {
  await setCookie({ demo: true });
}
export async function clearSession() {
  const store = await cookies();
  store.delete(COOKIE);
}

/**
 * Keep an active person signed in. A session cookie lasts 30 days from the day it was made; once it is more than a week old,
 * hand out a fresh 30 days. Called when someone opens the app, so anyone who uses WorshipHQ is never signed out mid-use.
 * It never revives a cookie that has expired or been signed out everywhere (password change or reset).
 */
export async function renewUserSession() {
  const store = await cookies();
  const token = store.get(COOKIE)?.value;
  if (!token) return;
  const payload = verify(token);
  if (!payload || !("uid" in payload)) return;
  let exp: unknown;
  try { exp = JSON.parse(Buffer.from(token.split(".")[0], "base64url").toString()).exp; } catch { return; }
  if (typeof exp === "number" && exp - Date.now() > USER_SESSION_MS - 7 * 24 * 60 * 60 * 1000) return; // made or renewed within the last week
  const user = await db.user.findUnique({ where: { id: payload.uid }, select: { sessionVersion: true } });
  if (!user || user.sessionVersion !== payload.sv) return;
  await setCookie({ uid: payload.uid, sv: user.sessionVersion });
}

// ── Remembered device ──
// After a correct sign-in code the person can keep this browser: for 60 days a correct password alone signs them in here,
// without another code. The cookie is signed for this one purpose, belongs to one user, and stops working when that user's
// password changes or is reset (sessionVersion), so it can never be used as a session or for anyone else.
const TRUSTED_COOKIE = "whq_device";
const TRUSTED_TTL = 60 * 24 * 60 * 60 * 1000;

export async function rememberDevice(userId: string) {
  const user = await db.user.findUnique({ where: { id: userId }, select: { sessionVersion: true } });
  if (!user) return;
  (await cookies()).set(TRUSTED_COOKIE, signToken("trusted-device", { td: userId, sv: user.sessionVersion }, TRUSTED_TTL), {
    httpOnly: true, sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/", maxAge: TRUSTED_TTL / 1000,
  });
}

/** Is this browser remembered for this user? */
export async function isTrustedDevice(userId: string): Promise<boolean> {
  const data = readToken<{ td?: string; sv?: number }>("trusted-device", (await cookies()).get(TRUSTED_COOKIE)?.value);
  if (!data || data.td !== userId) return false;
  const user = await db.user.findUnique({ where: { id: userId }, select: { sessionVersion: true } });
  return !!user && user.sessionVersion === data.sv;
}

// ── SuperAdmin (platform owner) ──
/**
 * Verify SuperAdmin credentials. The owner's password is the one in the environment, or the one set through
 * "Forgot password" (which replaces it). An extra admin has a password of their own. Returns who it was, or null.
 */
export type SaLogin = { kind: "owner"; email: string } | { kind: "admin"; id: string; email: string };

export async function checkSuperAdmin(email: string, password: string): Promise<SaLogin | null> {
  const typed = email.toLowerCase().trim();
  const { getSaSecurity, getSaAdminByEmail } = await import("@/lib/superadmin-security");
  if (typed === env.SUPERADMIN_EMAIL.toLowerCase()) {
    const { hash } = await getSaSecurity();
    let pwOk = false;
    if (hash) {
      pwOk = await bcrypt.compare(password, hash);
    } else {
      const expectedPw = env.SUPERADMIN_PASSWORD;
      if (!expectedPw) return null; // login disabled until a password is set
      // Constant-time password compare.
      const a = Buffer.from(password);
      const b = Buffer.from(expectedPw);
      pwOk = a.length === b.length && crypto.timingSafeEqual(a, b);
    }
    return pwOk ? { kind: "owner", email: typed } : null;
  }
  const admin = await getSaAdminByEmail(typed);
  if (admin?.active && admin.passwordHash && (await bcrypt.compare(password, admin.passwordHash))) {
    return { kind: "admin", id: admin.id, email: admin.email };
  }
  // Spend the same time whether or not the address exists.
  await bcrypt.compare(password, "$2a$10$CwTycUXWue0Thq9StjUM0uJ8e.5vWnHqHPsKcGkq0vJb0o8d6wKQa").catch(() => {});
  return null;
}

/** Which admin a SuperAdmin cookie belongs to, if it is still good: not from before a password reset, and not removed. */
async function saSessionIdentity(payload: { se?: number; sid?: string }): Promise<{ kind: "owner"; email: string; name: string } | { kind: "admin"; id: string; email: string; name: string } | null> {
  const { getSaSecurity, getSaAdminById } = await import("@/lib/superadmin-security");
  if (payload.sid) {
    const a = await getSaAdminById(payload.sid);
    if (!a || !a.active || (payload.se ?? 0) !== a.epoch) return null;
    // From here on, this request cannot read or change the churches the owner keeps private from this admin.
    if (a.hiddenChurchIds.length) {
      const [{ applyPrivateChurches }, { baseDb }] = await Promise.all([import("@/lib/private-churches"), import("@/lib/db")]);
      await applyPrivateChurches(a.hiddenChurchIds, baseDb);
    }
    return { kind: "admin", id: a.id, email: a.email, name: a.name };
  }
  if ((payload.se ?? 0) !== (await getSaSecurity()).epoch) return null;
  return { kind: "owner", email: env.SUPERADMIN_EMAIL, name: "Owner" };
}

export async function startSuperAdminSession(who: SaLogin = { kind: "owner", email: env.SUPERADMIN_EMAIL }) {
  if (who.kind === "admin") {
    const { getSaAdminById } = await import("@/lib/superadmin-security");
    const a = await getSaAdminById(who.id);
    await setCookie({ sa: true, sid: who.id, se: a?.epoch ?? 0 });
    return;
  }
  await setCookie({ sa: true });
}

/** The identity on the current SuperAdmin cookie, so entering or leaving a church keeps the same person. */
async function currentSaStamp(): Promise<{ sid?: string; se?: number }> {
  const token = (await cookies()).get(COOKIE)?.value;
  const payload = token ? verify(token) : null;
  return payload && "sa" in payload ? { sid: payload.sid, se: payload.sid ? payload.se : undefined } : {};
}

/**
 * SuperAdmin enters a church as support. `until` (ms epoch) makes the entry
 * expire on its own; `rid` ties it to its SupportAccess record.
 */
export async function startGhostSession(churchId: string, opts?: { until?: number; rid?: string }) {
  await setCookie({ sa: true, ghost: churchId, until: opts?.until, rid: opts?.rid, ...(await currentSaStamp()) });
}

/** Leave a church and return to the admin area. */
export async function stopGhostSession() {
  await setCookie({ sa: true, ...(await currentSaStamp()) });
}

export type SuperAdminWho = { email: string; name: string; role: "owner" | "admin"; id?: string; ghost?: string; rid?: string };

/** Returns the SuperAdmin identity if the current cookie is a SuperAdmin one. */
export async function getSuperAdmin(): Promise<SuperAdminWho | null> {
  const store = await cookies();
  const token = store.get(COOKIE)?.value;
  if (!token) return null;
  const payload = verify(token);
  if (!payload || !("sa" in payload)) return null;
  const who = await saSessionIdentity(payload);
  if (!who) return null;
  return { email: who.email, name: who.name, role: who.kind, id: who.kind === "admin" ? who.id : undefined, ghost: payload.ghost, rid: payload.rid };
}

/** Guard for /admin pages: returns the SuperAdmin or redirects to admin login. */
export async function requireSuperAdmin(): Promise<SuperAdminWho> {
  const sa = await getSuperAdmin();
  if (!sa) redirect("/admin/login");
  return sa;
}

/** Guard for what only the owner may do (adding or removing other admins). */
export async function requireSuperAdminOwner(): Promise<SuperAdminWho> {
  const sa = await requireSuperAdmin();
  if (sa.role !== "owner") throw new Error("Only the owner can do this.");
  return sa;
}

/** The paid features this church's plan doesn't include. */
async function lockedFeatures(churchId: string): Promise<string[]> {
  const { getChurchPlan } = await import("@/lib/plan-gate-server");
  const { getPlatformConfig } = await import("@/lib/data/platform-config");
  const { getChurchSub } = await import("@/lib/plan-gate-server");
  const [plan, cfg, sub, trial] = await Promise.all([getChurchPlan(churchId), getPlatformConfig(), getChurchSub(churchId), import("@/lib/trials").then((m) => m.getTrialAccess(churchId))]);
  // A trial can hold some features back: those stay locked until the church pays for the plan.
  const withheld = new Set(trial.withheld);
  // A Free church SuperAdmin switched the free month of Communications (SMS) on for.
  const trialSms = plan === "free" && commsTrialOf(sub, cfg.trials.comms.enabled).active;
  return ALL_FEATURES.filter((f) => !ALWAYS_ON_FEATURES.includes(f) && !(trialSms && f === "sms") && (withheld.has(f) || !planHasFeature(plan as PlanId, f, cfg.planTable)));
}

/** Current session (null when signed out). Reads a signed cookie and loads the DB user. */
async function _getSession(): Promise<Session | null> {
  const session = await _loadSession();
  // The demo sees everything. Real users AND SuperAdmin support get the church's plan, so support sees exactly what the
  // church sees (locks included). Support is still allowed to save on a locked screen: see assertPlanFeature.
  if (session && !session.isDemo) {
    session.planLocked = await lockedFeatures(session.churchId);
    // Staff & Payroll: "My pay" for anyone linked to an active staff record (one cheap query, skipped when the plan
    // does not include payroll). Support and the demo never get it.
    if (!session.impersonating && !session.planLocked.includes("payroll")) {
      const staff = await db.staffMember.findFirst({
        where: { churchId: session.churchId, status: { not: "left" }, OR: [{ userId: session.userId }, { person: { is: { user: { is: { id: session.userId } } } } }] },
        select: { id: true },
      });
      if (staff) {
        session.staffId = staff.id;
        if (!session.sections.includes("my-pay")) session.sections = [...session.sections, "my-pay"];
      }
    }
  }
  return session;
}

async function _loadSession(): Promise<Session | null> {
  const store = await cookies();
  const token = store.get(COOKIE)?.value;
  if (!token) return null;
  const payload = verify(token);
  if (!payload) return null;

  if ("demo" in payload) {
    const church = await db.church.findUnique({ where: { slug: "demo" } });
    if (!church) return null;
    return {
      userId: "demo",
      name: "Demo Visitor",
      email: "demo@worshiphq.org",
      role: "Owner",
      churchId: church.id,
      churchName: church.name,
      branch: "Accra Central",
      avatarName: "Demo Visitor",
      isDemo: true,
      sections: [...ALL_MODULES],
      manageSections: [...ALL_MODULES],
      canDelete: true,
    };
  }

  // SuperAdmin impersonating a church → synthesize an Owner session for it.
  // This identity is NOT a row in the church's User table, so it never appears
  // in their team/roles list. The SuperAdmin's email is never exposed here.
  if ("sa" in payload) {
    if (!payload.ghost) return null; // bare superadmin isn't an app session
    if (!(await saSessionIdentity(payload))) return null; // the password was reset, or the admin removed, since this entry began
    if (payload.until && payload.until < Date.now()) return null; // timed entry has lapsed
    // The entry must still be live on its SupportAccess record, so ending it takes effect at once.
    if (!payload.rid) return null;
    const access = await db.supportAccess.findFirst({
      where: { id: payload.rid, churchId: payload.ghost, status: "active", until: { gt: new Date() } },
      select: { id: true },
    });
    if (!access) return null;
    const church = await db.church.findUnique({ where: { id: payload.ghost } });
    if (!church) return null;
    return {
      userId: "support",
      name: "WorshipHQ Support",
      email: "",
      role: "Owner",
      churchId: church.id,
      churchName: church.name,
      branch: "All branches",
      avatarName: "WorshipHQ Support",
      isDemo: false, // live-church-ok: a session flag, not a church filter
      impersonating: true,
      sections: [...ALL_MODULES],
      manageSections: [...ALL_MODULES],
      canDelete: true,
    };
  }

  const user = await db.user.findUnique({
    where: { id: payload.uid },
    include: {
      // Runs on every request, so only what the session needs: the full church row carries all its settings and templates.
      church: { select: { name: true, isDemo: true, suspended: true, rolePermissions: true } },
      branch: { select: { name: true } },
      customRole: { select: { name: true, sections: true, manageSections: true, manageSplit: true, canDelete: true } },
      budgetDepartment: { select: { name: true } },
    },
  });
  if (!user) return null;
  // A password change or reset bumps sessionVersion, which signs out every older cookie.
  if (user.sessionVersion !== payload.sv) return null;

  // A staff self-service login (Staff & Payroll) only ever sees My pay.
  if (user.staffPortalOnly) {
    const access = resolveAccess({ role: user.role, staffPortalOnly: true });
    return {
      userId: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      customRole: "Staff",
      sections: access.sections,
      manageSections: access.manageSections,
      exactSections: true,
      canDelete: false,
      churchId: user.churchId,
      churchName: user.church.name,
      branch: user.branch?.name ?? "All branches",
      branchId: user.branchId,
      avatarName: user.name,
      avatarUrl: user.photoUrl,
      isDemo: user.church.isDemo,
      suspended: user.church.suspended,
      phoneVerified: user.phoneVerified,
      emailVerified: user.emailVerified,
      payroll: null,
      staffPortalOnly: true,
    };
  }

  // A scoped department-budget leader only ever sees their department's budget,
  // expenses and income - regardless of role.
  if (user.budgetDepartmentId) {
    // Scoped to just their department budget (income/expenses live inside it) -
    // never the church-wide Expenses/Accounting tabs.
    const scoped = ["budgets"];
    return {
      userId: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      customRole: user.customRole?.name ?? "Budget leader",
      sections: scoped,
      manageSections: scoped,
      exactSections: true,
      canDelete: false,
      churchId: user.churchId,
      churchName: user.church.name,
      budgetDepartmentId: user.budgetDepartmentId,
      budgetDepartmentName: user.budgetDepartment?.name ?? null,
      branch: user.branch?.name ?? "All branches",
      branchId: user.branchId,
      avatarName: user.name,
      avatarUrl: user.photoUrl,
      isDemo: user.church.isDemo,
      suspended: user.church.suspended,
      phoneVerified: user.phoneVerified,
      emailVerified: user.emailVerified,
    };
  }

  // Custom role overrides the built-in role's access + delete permission.
  // Church-level rolePermissions override the hardcoded defaults for built-in roles.
  // A built-in role adjusted on the Team screen is stored as { view, manage, canDelete } and means exactly that,
  // like a custom role. An older adjustment is a plain list of areas, each of which is viewed and managed.
  // Built-in roles manage everything they can see; custom roles manage only the
  // subset explicitly granted (falling back to all sections for legacy roles
  // saved before the View/Manage split existed).
  // An empty Manage list on a role saved with the View/Manage split means VIEW-ONLY. Only roles that
  // pre-date the split (manageSplit = false) keep managing everything they can see.
  // Payroll is private: resolveAccess strips it from every role and adds it only from the person's own payrollAccess
  // (or for the Main Admin). See src/lib/access-resolve.ts.
  const access = resolveAccess({
    role: user.role,
    customRole: user.customRole,
    churchOverrides: (user.church.rolePermissions as Record<string, unknown> | null) ?? {},
    payrollAccess: user.payrollAccess,
    isOwner: user.role === "Owner",
    ownerGetsPayroll: true,
  });
  const { sections, manageSections, canDelete } = access;

  return {
    userId: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    customRole: user.customRole?.name ?? null,
    sections,
    manageSections,
    // Custom roles mean exactly what was ticked - no sibling expansion.
    exactSections: access.exactSections,
    canDelete,
    churchId: user.churchId,
    churchName: user.church.name,
    branch: user.branch?.name ?? "All branches",
    branchId: user.branchId,
    avatarName: user.name,
    avatarUrl: user.photoUrl,
    isDemo: user.church.isDemo,
    suspended: user.church.suspended,
    phoneVerified: user.phoneVerified,
    emailVerified: user.emailVerified,
    payroll: access.payroll,
  };
}
export const getSession = cache(_getSession);

/**
 * For API routes: the session, or null when there is none OR the church is suspended.
 * The app layout draws the "Account suspended" screen, but a layout cannot stop a request that
 * never loads a page, so anything that serves data directly (exports, search, biometric sync) uses
 * this instead of getSession(). A support session is never refused.
 */
export async function getActiveSession(): Promise<Session | null> {
  const session = await getSession();
  if (session?.suspended && !session.impersonating) return null;
  return session;
}

/** Use in app pages/actions: returns the session or redirects to sign-in. */
export async function requireSession(): Promise<Session> {
  const session = await getSession();
  if (!session) redirect("/sign-in");
  return session;
}

/** Guard for write actions - demo church is read-only. */
export class DemoReadOnlyError extends Error {
  constructor() {
    super("This is the read-only demo. Create a free account to make changes.");
  }
}
/** The locked plan feature a section needs, or null when the church's plan includes it. */
export function planLockFor(session: Session, module: string): string | null {
  const feature = featureForSection(module);
  return feature && session.planLocked?.includes(feature) ? feature : null;
}

export class PlanLockedError extends Error {
  constructor(feature: string) {
    const plan = getMinimumPlan(feature);
    super(`${FEATURE_LABELS[feature] ?? feature} is part of the ${plan.charAt(0).toUpperCase() + plan.slice(1)} plan. The Main Admin can upgrade in Settings, Billing.`);
  }
}

/** Refuse an action whose feature the church's plan does not include (the feature key, not a permission section). */
export function assertPlanFeature(session: Session, feature: string) {
  if (!session.isDemo && !session.impersonating && session.planLocked?.includes(feature)) throw new PlanLockedError(feature);
}

export function assertCanWrite(session: Session, module?: string) {
  if (session.isDemo) throw new DemoReadOnlyError();
  // A suspended church is frozen. The layout hides the app from it, but a stale open tab or a hand-made
  // request can still reach a server action, so the refusal lives here as well.
  if (session.suspended && !session.impersonating) throw new Error("This church account is suspended. Please contact WorshipHQ support.");
  if (module && !session.impersonating) {
    const locked = planLockFor(session, module);
    if (locked) throw new PlanLockedError(locked);
  }
  // Given a section, the person must be allowed to MANAGE it, not just see it.
  if (module && !canManage(session, module)) throw new Error("Your role can view this but not make changes to it.");
}

/** Guard for delete actions - blocked for demo and for roles without delete rights. */
export function assertCanDelete(session: Session) {
  if (session.isDemo) throw new DemoReadOnlyError();
  if (!session.canDelete) throw new Error("Your role doesn't have permission to delete records.");
}

/** Require the session to have access to a module/section, else redirect.
 *  Parent-aware: holding a coarse parent key grants its fine sections. */
export async function requireModule(module: string): Promise<Session> {
  const session = await requireSession();
  if (!hasSection(session, module)) {
    redirect("/app");
  }
  // A section the plan doesn't include goes to the upgrade page, the same as its locked menu item.
  if (planLockFor(session, module)) redirect("/app/settings?tab=billing");
  return session;
}

/** Require the session to be able to manage (add/edit) a section, else redirect. */
export async function requireManage(module: string): Promise<Session> {
  const session = await requireSession();
  if (!canManage(session, module)) {
    redirect("/app");
  }
  if (planLockFor(session, module)) redirect("/app/settings?tab=billing");
  return session;
}

export { COOKIE as SESSION_COOKIE };
