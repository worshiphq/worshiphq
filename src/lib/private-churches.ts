import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { workAsyncStorage } from "next/dist/server/app-render/work-async-storage.external";
import type { PrismaClient } from "@prisma/client";

/**
 * Private churches: a church the owner keeps off one SuperAdmin's screens (SuperAdmin, Admin team).
 *
 * How it works: when that admin's session is read, the churches they may not see are attached to the request. From then
 * on every database call in that request leaves those churches out, whichever page, action or download it is (see the
 * proxy in lib/db.ts), so a page cannot forget to filter. Everyone else's requests go straight to the normal client.
 *
 * That admin's totals leave those churches out too, so every page with totals must say so: <ListedNote /> or listedHere()
 * (components/admin/listed-note.tsx). Never describe a reduced figure as covering all churches. Things that only work for
 * the whole platform (the carrier's SMS balance, receipt numbers, shared caches, jobs) run inside wholePlatform().
 */
export type PrivateScope = {
  ids: string[];
  /** Used to leave out log lines and emails that have no church id but name the church or write to its team. */
  names: string[];
  emails: string[];
  phones: string[];
};

const perRequest = new WeakMap<object, PrivateScope>();
const override = new AsyncLocalStorage<PrivateScope | null>();

/** What this request may not see, or null for everyone else. */
export function privateScope(): PrivateScope | null {
  const forced = override.getStore();
  if (forced !== undefined) return forced;
  const store = workAsyncStorage.getStore();
  return (store && perRequest.get(store)) ?? null;
}

export const isPrivate = (churchId: string | null | undefined) => !!churchId && !!privateScope()?.ids.includes(churchId);

/** Run with every church included: for platform totals, shared caches, and jobs that must cover every church. */
export const wholePlatform = <T>(fn: () => T): T => override.run(null, fn);

/** Run as an admin with these churches private (tests). */
export const withPrivate = <T>(scope: PrivateScope, fn: () => T): T => override.run(scope, fn);

/** Attach an admin's private churches to this request. Throws rather than carry on unfiltered. */
export async function applyPrivateChurches(ids: string[], base: PrismaClient): Promise<void> {
  if (!ids.length) return;
  const store = workAsyncStorage.getStore();
  if (!store) throw new Error("Private churches could not be applied to this request.");
  if (perRequest.has(store)) return;
  const scope = await wholePlatform(() => loadScope(ids, base));
  perRequest.set(store, scope);
}

export async function loadScope(ids: string[], base: PrismaClient): Promise<PrivateScope> {
  const rows = await base.church.findMany({ where: { id: { in: ids } }, select: { name: true, users: { select: { email: true, phone: true }, take: 200 } } });
  const users = rows.flatMap((r) => r.users);
  return {
    ids,
    names: rows.map((r) => r.name.trim()).filter((n) => n.length > 3),
    emails: [...new Set(users.map((u) => u.email).filter((e) => e.includes("@")))],
    phones: [...new Set(users.map((u) => (u.phone ?? "").replace(/\D/g, "").slice(-9)).filter((p) => p.length === 9))],
  };
}

type Where = Record<string, unknown>;

/** Models whose churchId may be empty. */
const OPTIONAL = new Set(["Coupon", "Receipt", "AdminAuditLog", "PlatformSmsLog", "EmailLog", "LifecycleSend", "MediaTrialMachine"]);
/** Models with no church of their own: nothing to leave out (or handled in `special`). */
const NO_CHURCH = new Set([
  "PlatformConfig", "Tag", "Registration", "CommunicationRecipient", "DayBornEntry", "SmsPurchase", "RateHit", "SuperAdminUser",
  "SuperAdminSecurity", "PhoneVerification", "SiteContent", "Announcement", "MediaBible", "MediaDownload", "PaymentSetting",
  "FollowUpAssignee", "BiometricDeviceCommand", "OwnerLedgerEntry", "EmailOptOut", "NotificationPref",
]);

const without = (field: string, words: string[], nullable: boolean): Where[] =>
  words.map((w) => {
    const no = { NOT: { [field]: { contains: w, mode: "insensitive" } } };
    return nullable ? { OR: [{ [field]: null }, no] } : no;
  });

/** The condition that leaves private churches out of one model, or null when it has nothing to do with a church. */
export function privateWhere(model: string, s: PrivateScope): Where | null {
  const notIn = { notIn: s.ids };
  if (model === "Church") return { id: notIn };
  if (model === "ReceiptRevision") return { receipt: { is: privateWhere("Receipt", s) } };
  if (model === "PersonTransfer") return { fromChurchId: notIn, toChurchId: notIn };
  if (model === "ChurchLinkInvite") return { parentChurchId: notIn };
  if (model === "NaloReport") return s.phones.length ? { AND: without("to", s.phones, true) } : null;
  if (NO_CHURCH.has(model)) return null;
  if (!OPTIONAL.has(model)) return { churchId: notIn };

  const and: Where[] = [{ OR: [{ churchId: null }, { churchId: notIn }] }];
  if (model === "Coupon") and.push({ OR: [{ usedByChurchId: null }, { usedByChurchId: notIn }] }, ...without("note", s.names, true));
  if (model === "Receipt") and.push(...without("toName", s.names, false), ...without("toOrg", s.names, true), ...without("toEmail", s.emails, true));
  if (model === "AdminAuditLog") and.push(...without("churchName", s.names, true), ...without("detail", [...s.names, ...s.ids], true));
  if (model === "PlatformSmsLog") and.push(...without("body", s.names, false), ...without("toNumbers", s.phones, false));
  if (model === "EmailLog") and.push(...without("subject", s.names, false), ...without("html", s.names, true), ...without("toAddrs", s.emails, false));
  if (model === "LifecycleSend") and.push(...without("email", s.emails, false));
  return { AND: and };
}

const READ_OR_CHANGE = new Set([
  "findMany", "findFirst", "findFirstOrThrow", "findUnique", "findUniqueOrThrow", "count", "aggregate", "groupBy",
  "update", "updateMany", "updateManyAndReturn", "delete", "deleteMany", "upsert",
]);

function refuseHidden(data: unknown, s: PrivateScope) {
  for (const d of Array.isArray(data) ? data : [data]) {
    const row = d as { churchId?: unknown; church?: { connect?: { id?: unknown } } } | undefined;
    const id = row?.churchId ?? row?.church?.connect?.id;
    if (typeof id === "string" && s.ids.includes(id)) throw new Error("Church not found.");
  }
}

/** A client that leaves these churches out of everything it reads or changes. */
export function privateClient(base: PrismaClient, s: PrivateScope): PrismaClient {
  return base.$extends({
    query: {
      $allModels: {
        async $allOperations({ model, operation, args, query }) {
          const a = (args ?? {}) as { where?: Where; data?: unknown; create?: unknown };
          if (operation.startsWith("create")) refuseHidden(a.data, s);
          if (operation === "upsert") refuseHidden(a.create, s);
          const extra = READ_OR_CHANGE.has(operation) ? privateWhere(model, s) : null;
          if (!extra) return query(args);
          const mine = a.where?.AND;
          const AND = [...(Array.isArray(mine) ? mine : mine ? [mine] : []), extra];
          return query({ ...a, where: { ...a.where, AND } } as typeof args);
        },
      },
    },
  }) as unknown as PrismaClient;
}
