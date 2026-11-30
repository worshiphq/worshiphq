import { requireModule } from "@/lib/auth";
import { canEdit } from "@/lib/permissions";
import { db } from "@/lib/db";
import { getAccountOptions } from "@/lib/data/accounts";
import { getWelfareData } from "@/lib/data/welfare";
import { getSmsBalance } from "@/lib/sms/credits";
import { WelfareClient } from "@/components/app/welfare-client";
import { createWelfareRecord } from "@/app/actions/welfare";
import { PageHeader } from "@/components/app/page-header";
import { ActionDialog, Field } from "@/components/app/action-dialog";
import { Plus } from "lucide-react";
import { listChurchDues, resolveDues, WELFARE } from "@/lib/dues";
import { churchHasFeature } from "@/lib/plan-gate-server";

export const metadata = { title: "Welfare & benevolence" };

const WELFARE_TYPES = ["financial", "food", "medical", "housing", "education", "other"];

/** Parse a "yyyy-mm" search param into {y, m}, or null. */
function parseYm(v?: string): { y: number; m: number } | null {
  if (!v) return null;
  const m = /^(\d{4})-(\d{1,2})$/.exec(v.trim());
  if (!m) return null;
  const y = parseInt(m[1], 10);
  const mo = parseInt(m[2], 10);
  if (y < 1980 || y > 2050 || mo < 1 || mo > 12) return null;
  return { y, m: mo };
}

export default async function WelfarePage({
  searchParams,
}: {
  searchParams: Promise<{ year?: string; from?: string; to?: string; dues?: string }>;
}) {
  const session = await requireModule("welfare");
  const { year: yearParam, from: fromParam, to: toParam, dues: duesParam } = await searchParams;
  // Which dues: welfare, or another the church added (Max). Unknown or locked dues fall back to welfare.
  const [canAddDues, duesList] = await Promise.all([churchHasFeature(session.churchId, "custom-dues"), listChurchDues(session.churchId)]);
  const dues = (await resolveDues(session.churchId, duesParam)) ?? (await resolveDues(session.churchId, WELFARE))!;
  const year = yearParam ? parseInt(yearParam, 10) : undefined;

  // Range mode: both from & to given and valid, with from ≤ to.
  const from = parseYm(fromParam);
  const to = parseYm(toParam);
  let range: { fromY: number; fromM: number; toY: number; toM: number } | undefined;
  if (from && to) {
    const ordered = from.y < to.y || (from.y === to.y && from.m <= to.m) ? { a: from, b: to } : { a: to, b: from };
    range = { fromY: ordered.a.y, fromM: ordered.a.m, toY: ordered.b.y, toM: ordered.b.m };
  }

  const [welfare, accounts, smsBalance, church] = await Promise.all([
    getWelfareData(session.churchId, year, range, dues),
    getAccountOptions(session.churchId),
    getSmsBalance(session.churchId),
    db.church.findUnique({ where: { id: session.churchId }, select: { welfareDuesReceiptTemplate: true, welfareDuesReminderTemplate: true } }),
  ]);
  const templates = dues.isWelfare
    ? { receipt: church?.welfareDuesReceiptTemplate ?? null, reminder: church?.welfareDuesReminderTemplate ?? null }
    : { receipt: dues.receiptTemplate, reminder: dues.reminderTemplate };

  const accountField = accounts.length > 1;

  return (
    <div>
      <PageHeader
        title={dues.isWelfare ? "Welfare & benevolence" : dues.name}
        description={dues.isWelfare
          ? "Track members’ monthly welfare dues - who has paid, who owes - and the aid your church gives out."
          : `Track members’ monthly ${dues.name} - who has paid, who owes - and what is paid out of it.`}
      >
        <ActionDialog
          triggerLabel={dues.isWelfare ? "Record aid" : "Record money out"}
          triggerIcon={<Plus />}
          variant="secondary"
          title={dues.isWelfare ? "Record welfare aid" : `Record money paid out of ${dues.name}`}
          description={dues.isWelfare ? "Support given out - financial, food, medical, etc. Deducts from the account." : "Money spent from these dues. Deducts from the account."}
          submitLabel={dues.isWelfare ? "Record aid" : "Record"}
          action={createWelfareRecord}
          disabled={!canEdit(session, "welfare")}
        >
          <input type="hidden" name="kind" value="aid" />
          <input type="hidden" name="duesId" value={dues.id} />
          <Field label="Recipient name" name="recipientName" placeholder="Full name" required />
          <Field label="Type" name="type" options={WELFARE_TYPES} />
          <Field label="Amount (GHS)" name="amount" type="number" inputMode="decimal" step="0.01" placeholder="0" />
          {accountField && (
            <Field label="Pay from account" name="accountId"
              options={accounts.map((a) => ({ label: `${a.name}${a.isDefault ? " (default)" : ""}`, value: a.id }))} />
          )}
          <Field label="Description" name="description" placeholder="Details of aid given..." />
          <Field label="Date" name="date" type="date" />
          <Field label="Link to member (optional)" name="personId" searchable
            peopleSearch={{ module: "welfare", who: "notInactive" }} />
        </ActionDialog>
      </PageHeader>

      <WelfareClient
        data={welfare}
        accounts={accounts}
        smsBalance={smsBalance}
        templates={templates}
        canWrite={canEdit(session, "welfare")}
        dues={{ id: dues.id, name: dues.name, isWelfare: dues.isWelfare }}
        duesList={duesList}
        canAddDues={canAddDues}
        templateDefaults={{ receipt: (await import("@/lib/dues")).defaultDuesReceipt(dues), reminder: (await import("@/lib/dues")).defaultDuesReminder(dues) }}
      />
    </div>
  );
}
