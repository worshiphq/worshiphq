/** Client-safe pieces of the Member score (Max): the parts, default weights, bands and note kinds. */

export type ScorePart = "attendance" | "punctuality" | "tithe" | "thanksgiving" | "notes";

export const SCORE_PARTS: { key: ScorePart; label: string; hint: string }[] = [
  { key: "attendance", label: "Coming to church", hint: "Services attended out of the services held" },
  { key: "punctuality", label: "Coming early", hint: "Check-ins at or before the service start (with the grace minutes). Only counts check-ins with a time: QR, self and door devices" },
  { key: "tithe", label: "Tithes", hint: "Months with a tithe recorded" },
  { key: "thanksgiving", label: "Thanksgiving and offerings", hint: "Months with a thanksgiving, offering or other gift recorded in their name" },
  { key: "notes", label: "Serving and helping", hint: "Appreciation notes added by the team (10 points in the period is full marks)" },
];

export type ScoreSettings = { weights: Record<ScorePart, number>; graceMinutes: number };

export const DEFAULT_SCORE_SETTINGS: ScoreSettings = {
  weights: { attendance: 40, punctuality: 15, tithe: 20, thanksgiving: 10, notes: 15 },
  graceMinutes: 10,
};

export function readScoreSettings(raw: unknown): ScoreSettings {
  const o = (raw && typeof raw === "object" ? raw : {}) as Partial<ScoreSettings>;
  const w = (o.weights && typeof o.weights === "object" ? o.weights : {}) as Partial<Record<ScorePart, unknown>>;
  const weights = { ...DEFAULT_SCORE_SETTINGS.weights };
  for (const p of SCORE_PARTS) {
    const v = Number(w[p.key]);
    if (Number.isFinite(v) && v >= 0 && v <= 100) weights[p.key] = Math.round(v);
  }
  const g = Number(o.graceMinutes);
  return { weights, graceMinutes: Number.isFinite(g) && g >= 0 && g <= 60 ? Math.round(g) : DEFAULT_SCORE_SETTINGS.graceMinutes };
}

export type Band = "faithful" | "steady" | "care";
export const BANDS: Record<Band, { label: string; hint: string; cls: string }> = {
  faithful: { label: "Faithful", hint: "80 and above", cls: "bg-success/15 text-success" },
  steady: { label: "Steady", hint: "50 to 79", cls: "bg-info/15 text-info" },
  care: { label: "Needs care", hint: "Below 50", cls: "bg-warning/15 text-warning" },
};
export const bandOf = (score: number): Band => (score >= 80 ? "faithful" : score >= 50 ? "steady" : "care");

export const NOTE_KINDS = [
  { key: "serving", label: "Serving" },
  { key: "helping", label: "Helping someone" },
  { key: "faithful", label: "Faithfulness" },
  { key: "other", label: "Something else" },
] as const;

export const PERIODS = [3, 6, 12] as const;

export type ScoreRow = {
  personId: string;
  name: string;
  memberId: string | null;
  photoUrl: string | null;
  score: number;
  band: Band;
  attended: number;
  held: number;
  early: number | null; // percent of timed check-ins that were on time, null when none had a time
  timed: number;
  titheMonths: number;
  giftMonths: number;
  months: number;
  notePoints: number;
};
