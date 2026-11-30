import Link from "@/components/ui/app-link";
import { ArrowLeft, Lock } from "lucide-react";
import { requireModule } from "@/lib/auth";
import { canEdit } from "@/lib/permissions";
import { PageHeader } from "@/components/app/page-header";
import { Card } from "@/components/ui/card";
import { getChurchLabels } from "@/lib/church-labels";
import { NamesEditor } from "./names-editor";

export const metadata = { title: "Your own names" };

/** Max: rename menu items, and the word for members who have stopped coming, so WorshipHQ uses the church's language. */
export default async function NamesPage() {
  const session = await requireModule("settings");
  const locked = !session.impersonating && !session.isDemo && !!session.planLocked?.includes("custom-labels");
  return (
    <div className="mx-auto max-w-3xl">
      <Link href="/app/settings?tab=branding" className="mb-3 inline-flex items-center gap-1.5 text-sm text-ink-muted hover:text-ink">
        <ArrowLeft className="size-4" /> Back to settings
      </Link>
      <PageHeader title="Your own names" description="Call things in WorshipHQ what your church calls them. Only the names change; everything keeps working the same." />
      {locked ? (
        <Card className="flex items-start gap-3 p-5 text-sm text-ink-muted">
          <Lock className="mt-0.5 size-4 shrink-0" />
          <span>Your own names come with the Max plan. <Link href="/app/settings?tab=billing" className="font-medium text-primary hover:underline">See plans</Link></span>
        </Card>
      ) : (
        <NamesEditor initial={await getChurchLabels(session.churchId)} canWrite={canEdit(session, "settings")} />
      )}
    </div>
  );
}
