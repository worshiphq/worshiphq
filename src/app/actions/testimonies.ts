"use server";

import { revalidatePath } from "next/cache";
import { requireModule, requireManage } from "@/lib/auth";
import { db } from "@/lib/db";
import { moveToBin } from "@/lib/recycle-bin";
import { logAudit } from "@/lib/audit";
import { ownedId } from "@/lib/tenant";

export async function createTestimony(formData: FormData) {
  const session = await requireManage("testimonies");
  if (session.isDemo) return;

  const title = String(formData.get("title") ?? "").trim();
  const body = String(formData.get("body") ?? "").trim();
  if (!title || !body) return;

  let category = String(formData.get("category") ?? "praise").trim();
  const categoryOther = String(formData.get("categoryOther") ?? "").trim();
  if (category === "other" && categoryOther) category = categoryOther;
  const personId = await ownedId("person", String(formData.get("personId") ?? "").trim() || null, session.churchId);
  const anonymous = formData.get("anonymous") === "on";
  const dateStr = String(formData.get("date") ?? "").trim();

  const testimony = await db.testimony.create({
    data: {
      churchId: session.churchId,
      title,
      body,
      category,
      personId,
      anonymous,
      status: "approved",
      ...(dateStr ? { date: new Date(dateStr) } : {}),
    },
  });

  await logAudit({ churchId: session.churchId, userId: session.userId, action: "create", entity: "testimony", entityId: testimony.id, detail: `Added testimony "${title}"` });

  const { notifyChurchAdmins } = await import("@/lib/notify/admins");
  await notifyChurchAdmins(session.churchId, {
    subject: "New testimony",
    push: { kind: "care", section: "testimonies", title: "New testimony", body: "A testimony was added. Open to review it.", url: "/app/testimonies", exceptUserId: session.userId },
    sms: `✨ New testimony at your church: "${title}". Open WorshipHQ to review or share it.`,
  });

  revalidatePath("/app/testimonies");
}

export async function deleteTestimony(formData: FormData) {
  const session = await requireManage("testimonies");
  if (session.isDemo) return;

  const id = String(formData.get("id"));
  const t = await db.testimony.findFirst({ where: { id, churchId: session.churchId }, select: { title: true } });
  await moveToBin(session, "testimony", "Testimony", id);
  await db.testimony.deleteMany({ where: { id, churchId: session.churchId } });
  if (t) await logAudit({ churchId: session.churchId, userId: session.userId, action: "delete", entity: "testimony", entityId: id, detail: `Deleted testimony "${t.title}"` });
  revalidatePath("/app/testimonies");
}

export async function toggleTestimonyStatus(formData: FormData) {
  const session = await requireManage("testimonies");
  if (session.isDemo) return;

  const id = String(formData.get("id"));
  const status = String(formData.get("status"));
  await db.testimony.updateMany({ where: { id, churchId: session.churchId }, data: { status } });
  revalidatePath("/app/testimonies");
}
