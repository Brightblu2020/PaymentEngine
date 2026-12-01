-- Step 5e: charger SKU on bookings, remove UPI QR payments, Admin self-approval of refunds.

-- 1. Charger SKU master
CREATE TABLE "charger_skus" (
    "id" UUID NOT NULL,
    "sku_code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "power_kw" DECIMAL(5,2),
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "charger_skus_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "charger_skus_sku_code_key" ON "charger_skus"("sku_code");

-- EXAMPLE SKU (placeholder): replace it with the real list in Settings → Charger SKUs.
INSERT INTO "charger_skus" ("id", "sku_code", "name", "description", "active")
VALUES ('00000000-0000-4000-8000-0000000000a1', 'JOLT-LITE', 'BrightBlu Jolt Lite', 'Example SKU seeded by migration; replace with the real list', true);

-- Existing bookings get the example SKU, then the column becomes required.
ALTER TABLE "bookings" ADD COLUMN "charger_sku_id" UUID;
UPDATE "bookings" SET "charger_sku_id" = '00000000-0000-4000-8000-0000000000a1' WHERE "charger_sku_id" IS NULL;
ALTER TABLE "bookings" ALTER COLUMN "charger_sku_id" SET NOT NULL;
CREATE INDEX "bookings_charger_sku_id_idx" ON "bookings"("charger_sku_id");
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_charger_sku_id_fkey" FOREIGN KEY ("charger_sku_id") REFERENCES "charger_skus"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "charger_skus_sku_code_trgm" ON "charger_skus" USING GIN ("sku_code" gin_trgm_ops);
CREATE INDEX "charger_skus_name_trgm" ON "charger_skus" USING GIN ("name" gin_trgm_ops);

-- 2. Remove UPI QR (test data only). Payments, invoices and refunds never reference QR requests in this phase;
--    the guard below stops the migration if one does, so no money record is lost.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "payments" WHERE "channel" = 'RAZORPAY_QR')
     OR EXISTS (SELECT 1 FROM "payments" p JOIN "payment_requests" r ON r."id" = p."payment_request_id" WHERE r."channel" = 'RAZORPAY_QR') THEN
    RAISE EXCEPTION 'QR payments exist; remove them by hand before this migration';
  END IF;
END $$;

DELETE FROM "jobs" WHERE "type" = 'REISSUE_QR'
   OR "ref_id" IN (SELECT "id"::text FROM "payment_requests" WHERE "channel" = 'RAZORPAY_QR');
DELETE FROM "email_logs" WHERE "payment_request_id" IN (SELECT "id" FROM "payment_requests" WHERE "channel" = 'RAZORPAY_QR');
DELETE FROM "payment_requests" WHERE "channel" = 'RAZORPAY_QR';

DROP INDEX "payment_requests_razorpay_qr_id_key";
ALTER TABLE "payment_requests" DROP COLUMN "qr_close_by",
DROP COLUMN "qr_image_path",
DROP COLUMN "razorpay_qr_id",
DROP COLUMN "reissue_count";

-- Channel enum keeps only RAZORPAY_LINK (the column stays so another channel can be added later).
CREATE TYPE "PaymentChannel_new" AS ENUM ('RAZORPAY_LINK');
ALTER TABLE "payment_requests" ALTER COLUMN "channel" TYPE "PaymentChannel_new" USING ("channel"::text::"PaymentChannel_new");
ALTER TABLE "payments" ALTER COLUMN "channel" TYPE "PaymentChannel_new" USING ("channel"::text::"PaymentChannel_new");
ALTER TYPE "PaymentChannel" RENAME TO "PaymentChannel_old";
ALTER TYPE "PaymentChannel_new" RENAME TO "PaymentChannel";
DROP TYPE "PaymentChannel_old";

-- QR email templates: drop any saved overrides (audited).
DO $$
DECLARE old_value jsonb;
BEGIN
  SELECT "value"::jsonb INTO old_value FROM "settings" WHERE "key" = 'email_templates' FOR UPDATE;
  IF old_value IS NOT NULL AND (old_value ? 'PAYMENT_REQUEST_QR' OR old_value ? 'QR_REISSUED') THEN
    UPDATE "settings" SET "value" = old_value - 'PAYMENT_REQUEST_QR' - 'QR_REISSUED', "version" = "version" + 1, "updated_by" = NULL, "updated_at" = now() WHERE "key" = 'email_templates';
    INSERT INTO "settings_history" ("id", "key", "old_value", "new_value", "changed_by", "changed_at")
    VALUES (gen_random_uuid(), 'email_templates', old_value, old_value - 'PAYMENT_REQUEST_QR' - 'QR_REISSUED', NULL, now());
    INSERT INTO "audit_logs" ("id", "action", "entity_type", "entity_id", "before", "after", "created_at")
    VALUES (gen_random_uuid(), 'SETTINGS_UPDATED', 'settings', 'email_templates',
            jsonb_build_object('removed', jsonb_build_object('PAYMENT_REQUEST_QR', old_value -> 'PAYMENT_REQUEST_QR', 'QR_REISSUED', old_value -> 'QR_REISSUED')),
            jsonb_build_object('actor', jsonb_build_object('type', 'system', 'migration', '20261130120000_charger_sku_remove_qr_self_approve')), now());
  END IF;
END $$;

-- 3. Admin self-approval flag
ALTER TABLE "refunds" ADD COLUMN "self_approved" BOOLEAN NOT NULL DEFAULT false;

-- App role (bb_app) needs access to the new table.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'bb_app') THEN
    GRANT SELECT, INSERT, UPDATE ON "charger_skus" TO bb_app;
  END IF;
END $$;
