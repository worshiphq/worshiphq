"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { getSession, assertCanWrite, assertPlanFeature } from "@/lib/auth";
import { canEdit, hasSection } from "@/lib/permissions";
import { audit } from "@/lib/audit";
import { NOTE_KINDS, readScoreSettings, SCORE_PARTS, type ScorePart } from "@/lib/member-score-shared";

type Result = { ok: true; message?: string } | { ok: false; error: string };

/** Who may use the Member score: the section (it shows giving patterns), on a plan that has it. */
async function actor(manage: boolean) {
  const session = await getSession();
  if (!session) return { error: "Please sign in again." } as const;
  if (!hasSection(session, "member-score")) return { error: "You do not have access to the Member score." } as const;
  if (manage && !canEdit(session, "member-score")) return { error: "You can view the Member score but not change it." } as const;
  try {
    assertPlanFeature(session, "member-score");
    if (manage) assertCanWrite(session);
  } catch (e) {
    return { error: (e as Error).message } as const;
  }
  return { session } as const;
}

export async function addMemberNote(input: { personId: string; kind: string; text: string; points: number }): Promise<Result> {
  const a = await actor(true);
  if ("error" in a) return { ok: false, error: a.error! };
  const s = a.session;
  const text = String(input.text ?? "").trim().slice(0, 500);
  if (!text) return { ok: false, error: "Write what they did." };
  const kind = NOTE_KINDS.some((k) => k.key === input.kind) ? input.kind : "other";
  const points = Math.min(5, Math.max(1, Math.round(Number(input.points) || 1)));
  const person = await db.person.findFirst({ where: { id: String(input.personId), churchId: s.churchId }, select: { id: true, firstName: true, lastName: true } });
  if (!person) return { ok: false, error: "That member was not found." };
  await db.memberNote.create({ data: { churchId: s.churchId, personId: person.id, authorId: s.userId, authorName: s.name, kind, text, points } });
  await audit(s, "create", "member-note", `Appreciation note for ${person.firstName} ${person.lastName} (${points} point${points === 1 ? "" : "s"})`, person.id);
  revalidatePath("/app/member-score");
  return { ok: true, message: `Note added for ${person.firstName}` };
}

export async function deleteMemberNote(id: string): Promise<Result> {
  const a = await actor(true);
  if ("error" in a) return { ok: false, error: a.error! };
  const s = a.session;
  const note = await db.memberNote.findFirst({ where: { id: String(id), churchId: s.churchId }, select: { id: true, personId: true } });
  if (!note) return { ok: false, error: "That note was already removed." };
  await db.memberNote.delete({ where: { id: note.id } });
  await audit(s, "delete", "member-note", "Removed an appreciation note", note.personId);
  revalidatePath("/app/member-score");
  return { ok: true, message: "Note removed" };
}

export type MemberNoteRow = { id: string; kind: string; text: string; points: number; authorName: string; createdAt: string };

export async function listMemberNotes(personId: string): Promise<MemberNoteRow[]> {
  const a = await actor(false);
  if ("error" in a) return [];
  const rows = await db.memberNote.findMany({
    where: { churchId: a.session.churchId, personId: String(personId) },
    orderBy: { createdAt: "desc" },
    take: 50,
    select: { id: true, kind: true, text: true, points: true, authorName: true, createdAt: true },
  });
  return rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() }));
}

export async function saveScoreSettings(input: { weights: Record<string, number>; graceMinutes: number }): Promise<Result> {
  const a = await actor(true);
  if ("error" in a) return { ok: false, error: a.error! };
  const s = a.session;
  if (s.role !== "Owner" && s.role !== "Admin") return { ok: false, error: "Only the Main Admin or an Admin can change how the score is worked out." };
  const clean = readScoreSettings(input);
  const total = SCORE_PARTS.reduce((n, p) => n + clean.weights[p.key as ScorePart], 0);
  if (total <= 0) return { ok: false, error: "Give at least one part some weight." };
  await db.church.update({ where: { id: s.churchId }, data: { scoreSettings: clean } });
  await audit(s, "update", "member-score", "Changed how the Member score is worked out");
  revalidatePath("/app/member-score");
  return { ok: true, message: "Saved. Scores now use your weights." };
}
