-- Step 5h: OEM-owned dealers, organisations on users, per-OEM invoice settings and email templates.
-- Test phase: this migration expects an EMPTY database (run `npm run db:reset`). It refuses to run if
-- dealers or bookings exist, so no data is reshaped silently.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "bookings") OR EXISTS (SELECT 1 FROM "dealers") THEN
    RAISE EXCEPTION 'Step 5h needs an empty database: run npm run db:reset -w apps/api (dev/test only)';
  END IF;
END $$;
CREATE TYPE "OrgType" AS ENUM ('BRIGHTBLU', 'OEM', 'DEALER');



ALTER TYPE "Role" ADD VALUE 'OEM_USER';
ALTER TYPE "Role" ADD VALUE 'OEM_ADMIN';
ALTER TYPE "Role" ADD VALUE 'DEALER_USER';

ALTER TABLE "bookings" DROP CONSTRAINT "bookings_dealer_id_fkey";

ALTER TABLE "bookings" DROP CONSTRAINT "bookings_oem_id_dealer_id_fkey";

ALTER TABLE "oem_dealers" DROP CONSTRAINT "oem_dealers_dealer_id_fkey";

ALTER TABLE "oem_dealers" DROP CONSTRAINT "oem_dealers_oem_id_fkey";

ALTER TABLE "dealers" ADD COLUMN     "dealer_code" TEXT NOT NULL,
ADD COLUMN     "oem_id" UUID NOT NULL;

ALTER TABLE "oem_pricing" ALTER COLUMN "survey_amount_paise" SET NOT NULL,
ALTER COLUMN "kit_amount_paise" SET NOT NULL,
ALTER COLUMN "gst_mode" SET NOT NULL,
ALTER COLUMN "gst_mode" SET DEFAULT 'INCLUSIVE';

ALTER TABLE "oems" ADD COLUMN     "email_sender_name" TEXT,
ADD COLUMN     "email_show_logo" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "users" ADD COLUMN     "dealer_id" UUID,
ADD COLUMN     "oem_id" UUID,
ADD COLUMN     "org_type" "OrgType" NOT NULL DEFAULT 'BRIGHTBLU',
ADD COLUMN     "public_id" TEXT NOT NULL DEFAULT gen_public_id('usr'::text),
ADD COLUMN     "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP;

DROP TABLE "oem_dealers";

CREATE TABLE "oem_invoice_settings" (
    "oem_id" UUID NOT NULL,
    "pattern" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "updated_by" UUID,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "oem_invoice_settings_pkey" PRIMARY KEY ("oem_id")
);

CREATE TABLE "oem_email_templates" (
    "id" UUID NOT NULL,
    "oem_id" UUID NOT NULL,
    "template_key" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "keep_in_thread" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "updated_by" UUID,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "oem_email_templates_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "oem_email_templates_oem_id_template_key_key" ON "oem_email_templates"("oem_id", "template_key");

CREATE INDEX "dealers_code_trgm" ON "dealers" USING GIN ("dealer_code" gin_trgm_ops);

CREATE UNIQUE INDEX "dealers_oem_id_dealer_code_key" ON "dealers"("oem_id", "dealer_code");

CREATE UNIQUE INDEX "dealers_id_oem_id_key" ON "dealers"("id", "oem_id");

CREATE UNIQUE INDEX "users_public_id_key" ON "users"("public_id");

ALTER TABLE "users" ADD CONSTRAINT "users_oem_id_fkey" FOREIGN KEY ("oem_id") REFERENCES "oems"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "users" ADD CONSTRAINT "users_dealer_id_fkey" FOREIGN KEY ("dealer_id") REFERENCES "dealers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "dealers" ADD CONSTRAINT "dealers_oem_id_fkey" FOREIGN KEY ("oem_id") REFERENCES "oems"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "bookings" ADD CONSTRAINT "bookings_dealer_id_oem_id_fkey" FOREIGN KEY ("dealer_id", "oem_id") REFERENCES "dealers"("id", "oem_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "oem_invoice_settings" ADD CONSTRAINT "oem_invoice_settings_oem_id_fkey" FOREIGN KEY ("oem_id") REFERENCES "oems"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "oem_email_templates" ADD CONSTRAINT "oem_email_templates_oem_id_fkey" FOREIGN KEY ("oem_id") REFERENCES "oems"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Survey/Kit amounts and GST mode are per OEM now (oem_pricing); only the GST rate stays global.
DELETE FROM "settings" WHERE "key" IN ('survey_amount_paise', 'kit_amount_paise', 'gst_mode');
-- Every existing OEM gets the default invoice pattern.
INSERT INTO "oem_invoice_settings" ("oem_id", "pattern") SELECT "id", 'BB/{CLIENT}/{FY}/{SEQ:4}' FROM "oems" ON CONFLICT DO NOTHING;
