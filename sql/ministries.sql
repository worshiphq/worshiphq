-- Ministries (Max, SuperAdmin-approved): a church runs a sub-congregation/ministry with its own members.
-- Run in the Supabase SQL editor BEFORE pushing the code (the app layout reads Church.ministriesEnabled on every page).
-- Adds only; safe to run more than once.

ALTER TABLE "Church" ADD COLUMN IF NOT EXISTS "ministriesEnabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Church" ADD COLUMN IF NOT EXISTS "ministriesMax" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS "Ministry" (
  "id"          TEXT NOT NULL,
  "churchId"    TEXT NOT NULL,
  "name"        TEXT NOT NULL,
  "meetingNote" TEXT,
  "archivedAt"  TIMESTAMP(3),
  "createdAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Ministry_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "Ministry_churchId_fkey" FOREIGN KEY ("churchId") REFERENCES "Church"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "Ministry_churchId_idx" ON "Ministry" ("churchId");
ALTER TABLE "Ministry" ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS "MinistryMember" (
  "id"           TEXT NOT NULL,
  "churchId"     TEXT NOT NULL,
  "ministryId"   TEXT NOT NULL,
  "personId"     TEXT NOT NULL,
  "ministryOnly" BOOLEAN NOT NULL DEFAULT false,
  "createdAt"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "MinistryMember_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "MinistryMember_churchId_fkey" FOREIGN KEY ("churchId") REFERENCES "Church"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "MinistryMember_ministryId_fkey" FOREIGN KEY ("ministryId") REFERENCES "Ministry"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "MinistryMember_personId_fkey" FOREIGN KEY ("personId") REFERENCES "Person"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "MinistryMember_ministryId_personId_key" ON "MinistryMember" ("ministryId", "personId");
CREATE INDEX IF NOT EXISTS "MinistryMember_churchId_idx" ON "MinistryMember" ("churchId");
CREATE INDEX IF NOT EXISTS "MinistryMember_personId_idx" ON "MinistryMember" ("personId");
ALTER TABLE "MinistryMember" ENABLE ROW LEVEL SECURITY;
