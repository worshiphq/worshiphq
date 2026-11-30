-- More than one kind of dues (Welfare, Building levy, Youth dues...), Max plan.
-- Every existing welfare row is tagged 'welfare', so welfare is unchanged.
-- Safe to run more than once.

-- ===== STEP 1: run in the Supabase SQL editor BEFORE pushing the code. Adds only; the live app keeps working. =====

CREATE TABLE IF NOT EXISTS "ChurchDues" (
  "id"               TEXT NOT NULL,
  "churchId"         TEXT NOT NULL,
  "name"             TEXT NOT NULL,
  "startDate"        TIMESTAMP(3),
  "receiptTemplate"  TEXT,
  "reminderTemplate" TEXT,
  "archivedAt"       TIMESTAMP(3),
  "createdAt"        TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ChurchDues_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ChurchDues_churchId_fkey" FOREIGN KEY ("churchId") REFERENCES "Church"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "ChurchDues_churchId_idx" ON "ChurchDues" ("churchId");
ALTER TABLE "ChurchDues" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "WelfareRate"   ADD COLUMN IF NOT EXISTS "duesId" TEXT NOT NULL DEFAULT 'welfare';
ALTER TABLE "WelfareDue"    ADD COLUMN IF NOT EXISTS "duesId" TEXT NOT NULL DEFAULT 'welfare';
ALTER TABLE "WelfareRecord" ADD COLUMN IF NOT EXISTS "duesId" TEXT NOT NULL DEFAULT 'welfare';

CREATE UNIQUE INDEX IF NOT EXISTS "WelfareRate_churchId_duesId_year_key" ON "WelfareRate" ("churchId", "duesId", "year");
CREATE UNIQUE INDEX IF NOT EXISTS "WelfareDue_churchId_duesId_personId_year_month_key" ON "WelfareDue" ("churchId", "duesId", "personId", "year", "month");
CREATE INDEX IF NOT EXISTS "WelfareRecord_churchId_duesId_idx" ON "WelfareRecord" ("churchId", "duesId");

-- ===== STEP 2: run AFTER the new code is live on Netlify. Removes the old one-rate-a-year rule so other dues can have their own. =====

DROP INDEX IF EXISTS "WelfareRate_churchId_year_key";
DROP INDEX IF EXISTS "WelfareDue_churchId_personId_year_month_key";
