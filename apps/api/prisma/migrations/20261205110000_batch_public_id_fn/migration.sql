-- Batch public ids (BTCH-XXXXXXXXXXXX) come from a function, like next_booking_public_id(): Postgres
-- rewrites inline default expressions, which Prisma would otherwise report as schema drift.
CREATE OR REPLACE FUNCTION next_batch_public_id() RETURNS text
LANGUAGE sql VOLATILE AS $$ SELECT replace(upper(gen_public_id('btch')), '_', '-') $$;

ALTER TABLE "payment_batches" ALTER COLUMN "public_id" SET DEFAULT next_batch_public_id();
