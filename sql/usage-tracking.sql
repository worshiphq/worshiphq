-- SuperAdmin › Usage: who signs in and which parts of WorshipHQ each church uses.
-- Run in the Supabase SQL editor BEFORE pushing the code. Adds one table only; safe to run more than once.

CREATE TABLE IF NOT EXISTS "UsageDay" (
  "id"       TEXT NOT NULL,
  "churchId" TEXT NOT NULL,
  "userId"   TEXT NOT NULL,
  "day"      DATE NOT NULL,
  "feature"  TEXT NOT NULL,
  "device"   TEXT,
  "count"    INTEGER NOT NULL DEFAULT 1,
  "lastAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "UsageDay_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "UsageDay_churchId_fkey" FOREIGN KEY ("churchId") REFERENCES "Church"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "UsageDay_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "UsageDay_userId_day_feature_key" ON "UsageDay" ("userId", "day", "feature");
CREATE INDEX IF NOT EXISTS "UsageDay_churchId_day_idx" ON "UsageDay" ("churchId", "day");
CREATE INDEX IF NOT EXISTS "UsageDay_day_idx" ON "UsageDay" ("day");
ALTER TABLE "UsageDay" ENABLE ROW LEVEL SECURITY;
