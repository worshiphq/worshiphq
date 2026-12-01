import { requireModule } from "@/lib/auth";
import { canEdit } from "@/lib/permissions";
import { computeMemberScores } from "@/lib/member-score";
import { BANDS, PERIODS, SCORE_PARTS, type Band } from "@/lib/member-score-shared";
import { PageHeader } from "@/components/app/page-header";
import { MemberScoreClient } from "@/components/app/member-score-client";

export const metadata = { title: "Member score" };

const PAGE = 25;

export default async function MemberScorePage({ searchParams }: { searchParams: Promise<{ months?: string; q?: string; band?: string; sort?: string; page?: string }> }) {
  const session = await requireModule("member-score");
  const sp = await searchParams;
  const months = PERIODS.includes(Number(sp.months) as (typeof PERIODS)[number]) ? Number(sp.months) : 3;
  const { rows, settings, used } = await computeMemberScores(session.churchId, months);

  const q = (sp.q ?? "").trim().toLowerCase();
  const band = sp.band && sp.band in BANDS ? (sp.band as Band) : null;
  const counts = { faithful: 0, steady: 0, care: 0 } as Record<Band, number>;
  for (const r of rows) counts[r.band]++;
  const filtered = rows
    .filter((r) => (!band || r.band === band) && (!q || r.name.toLowerCase().includes(q) || (r.memberId ?? "").toLowerCase().includes(q)))
    .sort((a, b) => (sp.sort === "low" ? a.score - b.score : sp.sort === "name" ? a.name.localeCompare(b.name) : b.score - a.score || a.name.localeCompare(b.name)));
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE));
  const page = Math.min(pages, Math.max(1, Number(sp.page) || 1));

  return (
    <div>
      <PageHeader
        title="Member score"
        description="See who is faithful so you can appreciate them, and who may need a visit. Built from coming to church, coming early, tithes, thanksgiving and the good things your team notes down. Amounts are never shown."
      />
      <MemberScoreClient
        rows={filtered.slice((page - 1) * PAGE, page * PAGE)}
        total={filtered.length}
        all={rows.length}
        counts={counts}
        page={page}
        pages={pages}
        months={months}
        query={{ q: sp.q ?? "", band: band ?? "", sort: sp.sort ?? "" }}
        settings={settings}
        used={used}
        parts={SCORE_PARTS}
        canNote={canEdit(session, "member-score") && !session.isDemo}
        canSettings={(session.role === "Owner" || session.role === "Admin") && !session.isDemo}
      />
    </div>
  );
}
