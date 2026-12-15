-- Private churches: which churches the owner keeps off an extra admin's screens. Additive; safe to run twice.
-- Run BEFORE deploying the code that uses it (admins are read with this column at every sign-in).
ALTER TABLE "SuperAdminUser" ADD COLUMN IF NOT EXISTS "hiddenChurchIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
