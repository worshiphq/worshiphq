/** Client-safe: when a staff member retires. An agreed extension (retireOn) wins over the date of birth plus the retirement age. */
export function retirementDate(dob: Date | string | null | undefined, retireOn: Date | string | null | undefined, retireAge: number): Date | null {
  if (retireOn) return new Date(retireOn);
  if (!dob) return null;
  const d = new Date(dob);
  return new Date(Date.UTC(d.getUTCFullYear() + retireAge, d.getUTCMonth(), d.getUTCDate()));
}

/** Whole months from `now` to `when`, rounded down (negative once it has passed). */
export function monthsUntil(when: Date, now = new Date()): number {
  let m = (when.getUTCFullYear() - now.getUTCFullYear()) * 12 + (when.getUTCMonth() - now.getUTCMonth());
  if (when.getUTCDate() < now.getUTCDate()) m--;
  return m;
}

export function daysUntilDate(when: Date, now = new Date()): number {
  const a = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const b = Date.UTC(when.getUTCFullYear(), when.getUTCMonth(), when.getUTCDate());
  return Math.round((b - a) / 86_400_000);
}

/** "in 5 months", "in 12 days", "today", "3 days ago". */
export function inWords(when: Date, now = new Date()): string {
  const days = daysUntilDate(when, now);
  if (days < 0) return days === -1 ? "yesterday" : `${-days} days ago`;
  if (days === 0) return "today";
  if (days < 45) return days === 1 ? "tomorrow" : `in ${days} days`;
  const m = monthsUntil(when, now);
  return m >= 24 ? `in ${Math.floor(m / 12)} years` : `in ${m} month${m === 1 ? "" : "s"}`;
}
