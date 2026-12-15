"use server";

import { churchHasFeature } from "@/lib/plan-gate-server";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { FORM_KINDS, collectExtraAnswers } from "@/lib/forms/kinds";
import { allowPublicSubmission } from "@/lib/public-guard";

export async function submitPublicPrayerRequest(formData: FormData) {
  const churchSlug = String(formData.get("churchSlug") ?? "").trim();
  if (!churchSlug) return;

  const church = await db.church.findUnique({
    where: { slug: churchSlug },
    select: { id: true, suspended: true, isDemo: true, prayerFormFields: true },
  });
  if (!church || church.isDemo || church.suspended) return;
  if (!(await churchHasFeature(church.id, "prayer-requests"))) return;
  if (!(await allowPublicSubmission("prayer", church.id))) return;

  const name = String(formData.get("name") ?? "").trim();
  const request = String(formData.get("request") ?? "").trim();
  const isAnonymous = formData.get("isAnonymous") === "yes" || formData.get("isAnonymous") === "on";
  const extra = collectExtraAnswers(FORM_KINDS.prayer.resolve(church.prayerFormFields), (id) => formData.getAll(id).map(String));
  if (!request) return;

  const displayName = isAnonymous || !name ? "Anonymous" : name;
  await db.prayerRequest.create({
    data: {
      churchId: church.id,
      name: displayName,
      request,
      isAnonymous: isAnonymous || !name,
      ...(extra.length ? { extra } : {}),
    },
  });

  const { notifyChurchAdmins } = await import("@/lib/notify/admins");
  await notifyChurchAdmins(church.id, {
    subject: "New prayer request",
    push: { kind: "care", section: "prayer-requests", title: "New prayer request", body: `${displayName} asked for prayer.`, url: "/app/prayer-requests" },
    sms: `🙏 New prayer request from ${displayName}: "${request.slice(0, 100)}${request.length > 100 ? "…" : ""}". Open WorshipHQ to respond.`,
  });

  redirect(`/pray/${churchSlug}/thank-you`);
}
