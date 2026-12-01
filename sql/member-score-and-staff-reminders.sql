-- Max: Member score (appreciation notes + weights) and staff retirement / contract reminders.
-- Run in the Supabase SQL editor BEFORE pushing the code. Adds only; safe to run more than once.

ALTER TABLE "Church" ADD COLUMN IF NOT EXISTS "scoreSettings" JSONB;

CREATE TABLE IF NOT EXISTS "MemberNote" (
  "id"         TEXT NOT NULL,
  "churchId"   TEXT NOT NULL,
  "personId"   TEXT NOT NULL,
  "authorId"   TEXT,
  "authorName" TEXT NOT NULL,
  "kind"       TEXT NOT NULL DEFAULT 'serving',
  "text"       TEXT NOT NULL,
  "points"     INTEGER NOT NULL DEFAULT 1,
  "createdAt"  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "MemberNote_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "MemberNote_churchId_fkey" FOREIGN KEY ("churchId") REFERENCES "Church"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "MemberNote_personId_fkey" FOREIGN KEY ("personId") REFERENCES "Person"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "MemberNote_churchId_personId_idx" ON "MemberNote" ("churchId", "personId");
CREATE INDEX IF NOT EXISTS "MemberNote_churchId_createdAt_idx" ON "MemberNote" ("churchId", "createdAt");
ALTER TABLE "MemberNote" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "StaffMember" ADD COLUMN IF NOT EXISTS "dateOfBirth" TIMESTAMP(3);
ALTER TABLE "StaffMember" ADD COLUMN IF NOT EXISTS "retireOn" TIMESTAMP(3);
ALTER TABLE "StaffMember" ADD COLUMN IF NOT EXISTS "contractEndsOn" TIMESTAMP(3);
ALTER TABLE "StaffMember" ADD COLUMN IF NOT EXISTS "retireAlertedFor" TEXT;
ALTER TABLE "StaffMember" ADD COLUMN IF NOT EXISTS "contractAlertedFor" TEXT;

ALTER TABLE "PayrollSettings" ADD COLUMN IF NOT EXISTS "retireAge" INTEGER NOT NULL DEFAULT 60;
ALTER TABLE "PayrollSettings" ADD COLUMN IF NOT EXISTS "retireNoticeMonths" INTEGER NOT NULL DEFAULT 6;
ALTER TABLE "PayrollSettings" ADD COLUMN IF NOT EXISTS "contractNoticeDays" INTEGER NOT NULL DEFAULT 60;
ALTER TABLE "PayrollSettings" ADD COLUMN IF NOT EXISTS "staffAlertsOn" BOOLEAN NOT NULL DEFAULT true;
