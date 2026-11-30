"use server";

import { revalidatePath } from "next/cache";
import { requireSession, assertCanWrite, assertPlanFeature } from "@/lib/auth";
import { audit } from "@/lib/audit";
import { saveChurchLabels } from "@/lib/church-labels";

/** Save the church's own names for menu items and for "away" (Max). Names only change what the team sees. */
export async function saveNames(input: { nav: Record<string, string>; away: string }) {
  const session = await requireSession();
  assertCanWrite(session, "settings");
  assertPlanFeature(session, "custom-labels");
  const saved = await saveChurchLabels(session.churchId, { nav: input.nav ?? {}, away: input.away ?? "" });
  const changed = Object.keys(saved.nav).length + (saved.away ? 1 : 0);
  await audit(session, "update", "settings", changed ? `Renamed ${changed} item(s) in the menu` : "Went back to the standard menu names");
  revalidatePath("/app", "layout");
  return { ok: true as const, changed };
}
