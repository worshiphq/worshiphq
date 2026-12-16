import "server-only";
import { db } from "@/lib/db";

const METHOD_LABEL: Record<string, string> = {
  MTN_MoMo: "MTN MoMo", Telecel_Cash: "Telecel Cash", AirtelTigo: "AirtelTigo", Card: "Card", Cash: "Cash",
};

export interface HarvestContributionRow {
  id: string;
  donorName: string;
  donorPhone: string | null;
  donorType: string;
  personId: string | null;
  amount: number;
  method: string;
  date: string;
  receiptSent: boolean;
  photoUrl: string | null;
  envelopeCount: number | null;
  note: string | null;
  /** A payment on a pledge made toward this harvest. It lives in Pledges (and is in the accounts from there), so it is read-only here. */
  fromPledge: boolean;
}

export interface HarvestData {
  harvest: {
    id: string;
    year: number;
    title: string;
    date: string | null;
    goal: number | null;
    raised: number;
  } | null;
  contributions: HarvestContributionRow[];
  totalRaised: number;
  contributorCount: number;
  memberCount: number;
  visitorCount: number;
  /** Counted lump sums (anonymous envelopes): total amount and envelopes. */
  anonymousTotal: number;
  envelopeCount: number;
}

/**
 * Payments on pledges made toward a harvest. They count toward the harvest like any other contribution, read straight
 * from Pledges, so the same money is never entered (or posted to the accounts) twice.
 */
export function harvestPledgePayments(churchId: string, harvestId: string) {
  return db.pledgePayment.findMany({
    where: { churchId, pledge: { harvestId } },
    orderBy: { date: "desc" },
    include: { pledge: { select: { donorName: true, donorPhone: true, donorType: true, personId: true, person: { select: { photoUrl: true } } } } },
  });
}

export async function getHarvestData(churchId: string, year: number): Promise<HarvestData> {
  const [harvest] = await Promise.all([
    db.harvest.findUnique({
      where: { churchId_year: { churchId, year } },
      include: {
        contributions: {
          orderBy: { date: "desc" },
          include: { person: { select: { photoUrl: true } } },
        },
      },
    }),
  ]);

  if (!harvest) {
    return { harvest: null, contributions: [], totalRaised: 0, contributorCount: 0, memberCount: 0, visitorCount: 0, anonymousTotal: 0, envelopeCount: 0 };
  }

  const pledgePayments = await harvestPledgePayments(churchId, harvest.id);
  const recorded: HarvestContributionRow[] = harvest.contributions.map((c) => ({
    id: c.id,
    donorName: c.donorName,
    donorPhone: c.donorPhone,
    donorType: c.donorType,
    personId: c.personId,
    amount: Number(c.amount),
    method: METHOD_LABEL[c.method] ?? "Cash",
    date: c.date.toISOString(),
    receiptSent: c.receiptSent,
    photoUrl: c.person?.photoUrl ?? null,
    envelopeCount: c.envelopeCount,
    note: c.note,
    fromPledge: false,
  }));
  const contributions = [
    ...recorded,
    ...pledgePayments.map((p): HarvestContributionRow => ({
      id: `pledge:${p.id}`,
      donorName: p.pledge.donorName,
      donorPhone: p.pledge.donorPhone,
      donorType: p.pledge.donorType === "visitor" ? "visitor" : "member",
      personId: p.pledge.personId,
      amount: Number(p.amount),
      method: METHOD_LABEL[p.method] ?? "Cash",
      date: p.date.toISOString(),
      receiptSent: false,
      photoUrl: p.pledge.person?.photoUrl ?? null,
      envelopeCount: null,
      note: p.note,
      fromPledge: true,
    })),
  ].sort((a, b) => b.date.localeCompare(a.date));

  const totalRaised = contributions.reduce((s, c) => s + c.amount, 0);
  const memberContribs = contributions.filter((c) => c.donorType === "member");
  const visitorContribs = contributions.filter((c) => c.donorType === "visitor");
  const anonymous = contributions.filter((c) => c.donorType === "anonymous");

  return {
    harvest: {
      id: harvest.id,
      year: harvest.year,
      title: harvest.title,
      date: harvest.date?.toISOString() ?? null,
      goal: harvest.goal ? Number(harvest.goal) : null,
      raised: totalRaised,
    },
    contributions,
    totalRaised,
    // Named contributions, plus each counted envelope as one contributor.
    contributorCount: memberContribs.length + visitorContribs.length + anonymous.reduce((s, c) => s + (c.envelopeCount ?? 0), 0),
    memberCount: memberContribs.length,
    visitorCount: visitorContribs.length,
    anonymousTotal: anonymous.reduce((s, c) => s + c.amount, 0),
    envelopeCount: anonymous.reduce((s, c) => s + (c.envelopeCount ?? 0), 0),
  };
}
