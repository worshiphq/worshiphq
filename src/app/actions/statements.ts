"use server";

import { requireSession } from "@/lib/auth";
import { queryDonors, getStatement, statementYear } from "@/lib/data/statements";

async function giving() {
  const session = await requireSession();
  if (!session.isDemo && !session.impersonating && session.sections && !session.sections.includes("giving")) throw new Error("Not allowed.");
  return session;
}

/** One page of one year's donors for a search. Called as the user types. */
export async function searchDonors(search: string, filters: { year: number }, page: number) {
  const session = await giving();
  return queryDonors(session.churchId, statementYear(filters?.year), search, page);
}

/** The full statement for one donor, loaded when their row is opened. */
export async function loadStatement(personId: string, year?: number) {
  const session = await giving();
  return getStatement(session.churchId, statementYear(year), personId);
}
