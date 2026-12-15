// Past records: the rules shared by the grid (browser) and the server. PURE, so they can be tested directly.
//
// Every box in the grid is one record with a fixed key, kept in Gift.reference (unique per church) or Expense.sourceId.
// Saving the same box twice therefore updates the one record: nothing can be entered twice by accident.

export const PAST_PREFIX = "past:";
/** The earliest year old records can be entered for. */
export const PAST_MIN_YEAR = 1980;
/** One save carries at most this many boxes (a full month of services, or a page of members, is far below it). */
export const PAST_MAX_CELLS = 800;

const YMD = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const YM = /^\d{4}-(0[1-9]|1[0-2])$/;

export const isYm = (v: unknown): v is string => typeof v === "string" && YM.test(v);
/** A real calendar day ("2025-02-30" is refused). */
export function isYmd(v: unknown): v is string {
  if (typeof v !== "string" || !YMD.test(v)) return false;
  return new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;
}

/** What was typed or pasted: "1,250.50", "GHS 500", "₵ 40". Empty is null (no record); anything else that is not an amount is undefined. */
export function parseAmount(raw: string | number | null | undefined): number | null | undefined {
  if (raw === null || raw === undefined) return null;
  const s = String(raw).replace(/GHS|GH₵|GHC|GH¢|₵|¢/gi, "").replace(/[,\s ]/g, "");
  if (s === "" || s === "-") return null;
  if (!/^\d+(\.\d+)?$/.test(s)) return undefined;
  const n = Math.round(Number(s) * 100) / 100;
  if (!Number.isFinite(n) || n > 99_999_999) return undefined;
  return n === 0 ? null : n;
}

export const serviceSlug = (name: string | null | undefined) =>
  (name ?? "").trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 50) || "all";

export const serviceKeyOf = (ymd: string, service: string | null | undefined, fundId: string) => `past:svc:${ymd}:${serviceSlug(service)}:${fundId}`;
export const monthKeyOf = (ym: string, fundId: string) => `past:mon:${ym}:${fundId}`;
export const memberKeyOf = (ym: string, fundId: string, personId: string) => `past:mem:${ym}:${fundId}:${personId}`;
export const expenseKeyOf = (ym: string, category: string) => `past:${ym}:${category.trim().toLowerCase()}`;

/** The last day of a month, or today for the month we are in (a record is never dated in the future). */
export function monthEndYmd(ym: string, todayYmd: string): string {
  const [y, m] = ym.split("-").map(Number);
  const end = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  return end > todayYmd ? todayYmd : end;
}

/** Every date of one weekday in a month (0 = Sunday), up to today. */
export function weekdaysInMonth(ym: string, weekday: number, todayYmd: string): string[] {
  const [y, m] = ym.split("-").map(Number);
  const out: string[] = [];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  for (let d = 1; d <= last; d++) {
    const dt = new Date(Date.UTC(y, m - 1, d));
    const ymd = dt.toISOString().slice(0, 10);
    if (dt.getUTCDay() === weekday && ymd <= todayYmd) out.push(ymd);
  }
  return out;
}

export const monthsOf = (year: number, todayYmd: string) =>
  Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, "0")}`).filter((ym) => ym <= todayYmd.slice(0, 7));

/** A block copied from Excel or Google Sheets, as rows of cells. */
export function parsePaste(text: string): string[][] {
  return text.replace(/\r/g, "").replace(/\n+$/, "").split("\n").map((l) => l.split("\t").map((c) => c.trim()));
}

export const isPastDate = (ymd: string, todayYmd: string, days: number) =>
  isYmd(ymd) && Date.parse(`${todayYmd}T00:00:00Z`) - Date.parse(`${ymd}T00:00:00Z`) > days * 86400000;
