-- Step 5g (phase 1): multi-OEM groundwork, uuid booking keys, public IDs, partner-API tables.
-- Data is migrated in place: every existing row ends up under Honda; nothing is deleted.

-- ---------- helpers ----------
-- Readable, non-sequential public IDs: <prefix>_<12 chars of a lower-case base32 alphabet>.
CREATE FUNCTION gen_public_id(prefix text) RETURNS text LANGUAGE sql VOLATILE AS $$
  SELECT prefix || '_' || string_agg(substr('0123456789abcdefghjkmnpqrstvwxyz', 1 + floor(random() * 32)::int, 1), '')
  FROM generate_series(1, 12)
$$;
-- Booking reference BK-YY-NNNNNN (YY = IST year of creation, NNNNNN = global sequence).
CREATE SEQUENCE booking_public_id_seq;
CREATE FUNCTION next_booking_public_id() RETURNS text LANGUAGE sql VOLATILE AS $$
  SELECT 'BK-' || to_char(now() AT TIME ZONE 'Asia/Kolkata', 'YY') || '-' || lpad(nextval('booking_public_id_seq')::text, 6, '0')
$$;

CREATE TYPE "OemStatus" AS ENUM ('DRAFT', 'ACTIVE', 'SUSPENDED');
CREATE TYPE "ActorType" AS ENUM ('USER', 'SYSTEM', 'API_CLIENT');
CREATE TYPE "ApiClientStatus" AS ENUM ('ACTIVE', 'SUSPENDED');
CREATE TYPE "WebhookDeliveryStatus" AS ENUM ('PENDING', 'DELIVERED', 'FAILED');

-- ---------- OEMs ----------
ALTER TABLE "oems"
  ADD COLUMN "public_id" TEXT,
  ADD COLUMN "status" "OemStatus" NOT NULL DEFAULT 'DRAFT',
  ADD COLUMN "logo_path" TEXT,
  ADD COLUMN "support_contact" TEXT,
  ADD COLUMN "created_by" UUID,
  ADD COLUMN "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ADD COLUMN "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1;
UPDATE "oems" SET "public_id" = 'oem_' || lower("code"), "status" = CASE WHEN "active" THEN 'ACTIVE'::"OemStatus" ELSE 'SUSPENDED'::"OemStatus" END;
ALTER TABLE "oems" ALTER COLUMN "public_id" SET NOT NULL, ALTER COLUMN "public_id" SET DEFAULT gen_public_id('oem'::text),
  DROP COLUMN "active";
CREATE UNIQUE INDEX "oems_public_id_key" ON "oems"("public_id");
CREATE UNIQUE INDEX "oems_invoice_client_code_key" ON "oems"("invoice_client_code");

-- ---------- public IDs, timestamps and versions on existing tables (volatile defaults fill each row) ----------
ALTER TABLE "dealers" ADD COLUMN "public_id" TEXT NOT NULL DEFAULT gen_public_id('dlr'::text),
  ADD COLUMN "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP, ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "charger_skus" ADD COLUMN "public_id" TEXT NOT NULL DEFAULT gen_public_id('sku'::text), ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "payment_requests" ADD COLUMN "public_id" TEXT NOT NULL DEFAULT gen_public_id('prq'::text),
  ADD COLUMN "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP, ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "payments" ADD COLUMN "public_id" TEXT NOT NULL DEFAULT gen_public_id('pay'::text),
  ADD COLUMN "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP, ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "refunds" ADD COLUMN "public_id" TEXT NOT NULL DEFAULT gen_public_id('rfd'::text), ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "booking_stages" ADD COLUMN "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ADD COLUMN "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP, ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1;
CREATE UNIQUE INDEX "dealers_public_id_key" ON "dealers"("public_id");
CREATE UNIQUE INDEX "charger_skus_public_id_key" ON "charger_skus"("public_id");
CREATE UNIQUE INDEX "payment_requests_public_id_key" ON "payment_requests"("public_id");
CREATE UNIQUE INDEX "payments_public_id_key" ON "payments"("public_id");
CREATE UNIQUE INDEX "refunds_public_id_key" ON "refunds"("public_id");

-- ---------- new tables ----------
CREATE TABLE "oem_dealers" (
    "id" UUID NOT NULL,
    "oem_id" UUID NOT NULL,
    "dealer_id" UUID NOT NULL,
    "oem_dealer_code" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "oem_dealers_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "oem_charger_skus" (
    "id" UUID NOT NULL,
    "oem_id" UUID NOT NULL,
    "charger_sku_id" UUID NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "oem_charger_skus_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "oem_pricing" (
    "oem_id" UUID NOT NULL,
    "survey_amount_paise" BIGINT,
    "kit_amount_paise" BIGINT,
    "gst_mode" "GstMode",
    "updated_by" UUID,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "oem_pricing_pkey" PRIMARY KEY ("oem_id")
);

CREATE TABLE "user_oem_access" (
    "user_id" UUID NOT NULL,
    "oem_id" UUID NOT NULL,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_oem_access_pkey" PRIMARY KEY ("user_id","oem_id")
);

CREATE TABLE "api_clients" (
    "id" UUID NOT NULL,
    "public_id" TEXT NOT NULL DEFAULT gen_public_id('apc'::text),
    "name" TEXT NOT NULL,
    "status" "ApiClientStatus" NOT NULL DEFAULT 'ACTIVE',
    "allowed_oem_ids" UUID[] DEFAULT ARRAY[]::UUID[],
    "scopes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "api_clients_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "api_keys" (
    "id" UUID NOT NULL,
    "api_client_id" UUID NOT NULL,
    "key_prefix" TEXT NOT NULL,
    "key_hash" TEXT NOT NULL,
    "last_used_at" TIMESTAMPTZ(6),
    "expires_at" TIMESTAMPTZ(6),
    "revoked_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "api_keys_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "idempotency_keys" (
    "id" UUID NOT NULL,
    "api_client_id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "request_hash" TEXT NOT NULL,
    "response_status" INTEGER,
    "response_snapshot" JSONB,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "idempotency_keys_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "outbound_webhooks" (
    "id" UUID NOT NULL,
    "api_client_id" UUID NOT NULL,
    "url" TEXT NOT NULL,
    "secret" TEXT NOT NULL,
    "events" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "outbound_webhooks_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "outbound_webhook_deliveries" (
    "id" UUID NOT NULL,
    "webhook_id" UUID NOT NULL,
    "event" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "status" "WebhookDeliveryStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ(6),
    "response_status" INTEGER,
    "last_error" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "delivered_at" TIMESTAMPTZ(6),

    CONSTRAINT "outbound_webhook_deliveries_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "oem_dealers_dealer_id_idx" ON "oem_dealers"("dealer_id");
CREATE UNIQUE INDEX "oem_dealers_oem_id_oem_dealer_code_key" ON "oem_dealers"("oem_id", "oem_dealer_code");
CREATE UNIQUE INDEX "oem_dealers_oem_id_dealer_id_key" ON "oem_dealers"("oem_id", "dealer_id");
CREATE INDEX "oem_charger_skus_charger_sku_id_idx" ON "oem_charger_skus"("charger_sku_id");
CREATE UNIQUE INDEX "oem_charger_skus_oem_id_charger_sku_id_key" ON "oem_charger_skus"("oem_id", "charger_sku_id");
CREATE UNIQUE INDEX "api_clients_public_id_key" ON "api_clients"("public_id");
CREATE UNIQUE INDEX "api_keys_key_prefix_key" ON "api_keys"("key_prefix");
CREATE INDEX "api_keys_api_client_id_idx" ON "api_keys"("api_client_id");
CREATE UNIQUE INDEX "idempotency_keys_api_client_id_key_key" ON "idempotency_keys"("api_client_id", "key");
CREATE INDEX "outbound_webhooks_api_client_id_idx" ON "outbound_webhooks"("api_client_id");
CREATE INDEX "outbound_webhook_deliveries_status_next_attempt_at_idx" ON "outbound_webhook_deliveries"("status", "next_attempt_at");

-- ---------- backfill: dealers and SKUs -> Honda ----------
INSERT INTO "oem_dealers" ("id", "oem_id", "dealer_id", "oem_dealer_code", "active")
SELECT gen_random_uuid(), d."oem_id", d."id", d."dealer_code", d."active" FROM "dealers" d;
INSERT INTO "oem_charger_skus" ("id", "oem_id", "charger_sku_id", "active")
SELECT gen_random_uuid(), '00000000-0000-4000-8000-000000000001'::uuid, s."id", s."active" FROM "charger_skus" s;

-- ---------- bookings: uuid primary key, public_id, oem_booking_id ----------
ALTER TABLE "bookings"
  ADD COLUMN "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN "public_id" TEXT,
  ADD COLUMN "api_client_id" UUID,
  ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1;
UPDATE "bookings" b SET "public_id" = 'BK-' || to_char(b."created_at" AT TIME ZONE 'Asia/Kolkata', 'YY') || '-' || lpad(x.n::text, 6, '0')
FROM (SELECT "booking_id", row_number() OVER (ORDER BY "created_at", "booking_id") AS n FROM "bookings") x
WHERE x."booking_id" = b."booking_id";
SELECT setval('booking_public_id_seq', GREATEST((SELECT count(*) FROM "bookings"), 1), (SELECT count(*) > 0 FROM "bookings"));

-- Children: add the uuid next to the old text key, fill it, and stop if any row cannot be linked.
ALTER TABLE "booking_stages" ADD COLUMN "booking_uuid" UUID;
ALTER TABLE "follow_ups" ADD COLUMN "booking_uuid" UUID;
ALTER TABLE "commissionings" ADD COLUMN "booking_uuid" UUID;
ALTER TABLE "email_logs" ADD COLUMN "booking_uuid" UUID;
ALTER TABLE "reconciliation_items" ADD COLUMN "booking_uuid" UUID;
UPDATE "booking_stages" c SET "booking_uuid" = b."id" FROM "bookings" b WHERE b."booking_id" = c."booking_id";
UPDATE "follow_ups" c SET "booking_uuid" = b."id" FROM "bookings" b WHERE b."booking_id" = c."booking_id";
UPDATE "commissionings" c SET "booking_uuid" = b."id" FROM "bookings" b WHERE b."booking_id" = c."booking_id";
UPDATE "email_logs" c SET "booking_uuid" = b."id" FROM "bookings" b WHERE b."booking_id" = c."booking_id";
UPDATE "reconciliation_items" c SET "booking_uuid" = b."id" FROM "bookings" b WHERE b."booking_id" = c."booking_id";
DO $$
DECLARE n bigint;
BEGIN
  SELECT (SELECT count(*) FROM "booking_stages" WHERE "booking_uuid" IS NULL)
       + (SELECT count(*) FROM "follow_ups" WHERE "booking_id" IS NOT NULL AND "booking_uuid" IS NULL)
       + (SELECT count(*) FROM "commissionings" WHERE "booking_uuid" IS NULL)
       + (SELECT count(*) FROM "email_logs" WHERE "booking_id" IS NOT NULL AND "booking_uuid" IS NULL)
       + (SELECT count(*) FROM "reconciliation_items" WHERE "booking_id" IS NOT NULL AND "booking_uuid" IS NULL) INTO n;
  IF n > 0 THEN RAISE EXCEPTION 'Step 5g: % row(s) reference a booking that does not exist; fix them before migrating', n; END IF;
END $$;

DROP INDEX "commissionings_one_active_per_booking";
ALTER TABLE "booking_stages" DROP CONSTRAINT "booking_stages_booking_id_fkey";
ALTER TABLE "commissionings" DROP CONSTRAINT "commissionings_booking_id_fkey";
ALTER TABLE "follow_ups" DROP CONSTRAINT "follow_ups_booking_id_fkey";
ALTER TABLE "booking_stages" DROP COLUMN "booking_id";
ALTER TABLE "follow_ups" DROP COLUMN "booking_id";
ALTER TABLE "commissionings" DROP COLUMN "booking_id";
ALTER TABLE "email_logs" DROP COLUMN "booking_id";
ALTER TABLE "reconciliation_items" DROP COLUMN "booking_id";
ALTER TABLE "booking_stages" RENAME COLUMN "booking_uuid" TO "booking_id";
ALTER TABLE "follow_ups" RENAME COLUMN "booking_uuid" TO "booking_id";
ALTER TABLE "commissionings" RENAME COLUMN "booking_uuid" TO "booking_id";
ALTER TABLE "email_logs" RENAME COLUMN "booking_uuid" TO "booking_id";
ALTER TABLE "reconciliation_items" RENAME COLUMN "booking_uuid" TO "booking_id";
ALTER TABLE "booking_stages" ALTER COLUMN "booking_id" SET NOT NULL;
ALTER TABLE "commissionings" ALTER COLUMN "booking_id" SET NOT NULL;

-- The old key becomes the OEM's booking ID, unique per OEM.
DROP INDEX "bookings_booking_id_trgm";
ALTER TABLE "bookings" DROP CONSTRAINT "bookings_pkey";
ALTER TABLE "bookings" RENAME COLUMN "booking_id" TO "oem_booking_id";
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_pkey" PRIMARY KEY ("id");
-- The uuid default only filled existing rows; the app generates new ids (Prisma @default(uuid())).
ALTER TABLE "bookings" ALTER COLUMN "public_id" SET NOT NULL, ALTER COLUMN "public_id" SET DEFAULT next_booking_public_id(),
  ALTER COLUMN "oem_id" DROP DEFAULT, ALTER COLUMN "id" DROP DEFAULT;
CREATE UNIQUE INDEX "bookings_public_id_key" ON "bookings"("public_id");
CREATE UNIQUE INDEX "bookings_oem_id_oem_booking_id_key" ON "bookings"("oem_id", "oem_booking_id");
CREATE INDEX "bookings_oem_booking_id_trgm" ON "bookings" USING GIN ("oem_booking_id" gin_trgm_ops);
CREATE INDEX "bookings_public_id_trgm" ON "bookings" USING GIN ("public_id" gin_trgm_ops);
CREATE UNIQUE INDEX "booking_stages_booking_id_stage_key" ON "booking_stages"("booking_id", "stage");
CREATE INDEX "commissionings_booking_id_idx" ON "commissionings"("booking_id");
-- One active commissioning per booking (partial index; Prisma cannot express it, see schema.prisma).
CREATE UNIQUE INDEX "commissionings_one_active_per_booking" ON "commissionings"("booking_id") WHERE "status" IN ('DRAFT', 'SUBMITTED', 'COMPLETED');

-- ---------- invoices and counters per OEM ----------
ALTER TABLE "invoices" ADD COLUMN "public_id" TEXT NOT NULL DEFAULT gen_public_id('inv'::text),
  ADD COLUMN "oem_id" UUID, ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1;
UPDATE "invoices" i SET "oem_id" = b."oem_id" FROM "booking_stages" bs JOIN "bookings" b ON b."id" = bs."booking_id" WHERE bs."id" = i."booking_stage_id";
ALTER TABLE "invoices" ALTER COLUMN "oem_id" SET NOT NULL;
DROP INDEX "invoices_fy_seq_key";
CREATE UNIQUE INDEX "invoices_public_id_key" ON "invoices"("public_id");
CREATE UNIQUE INDEX "invoices_oem_id_fy_seq_key" ON "invoices"("oem_id", "fy", "seq");
-- Existing counters are Honda's series; it continues from last_seq without a gap or reset.
ALTER TABLE "invoice_counters" ADD COLUMN "oem_id" UUID;
UPDATE "invoice_counters" SET "oem_id" = '00000000-0000-4000-8000-000000000001'::uuid;
ALTER TABLE "invoice_counters" ALTER COLUMN "oem_id" SET NOT NULL, DROP CONSTRAINT "invoice_counters_pkey";
ALTER TABLE "invoice_counters" ADD CONSTRAINT "invoice_counters_pkey" PRIMARY KEY ("oem_id", "fy");

-- ---------- users, audit ----------
ALTER TABLE "users" ADD COLUMN "preferred_oem_id" UUID;
ALTER TABLE "audit_logs" ADD COLUMN "actor_type" "ActorType";
-- New audit rows get USER when an actor is set, else SYSTEM (API clients will set API_CLIENT explicitly).
-- Rows written before this migration keep NULL: the log is append-only and is not rewritten.
CREATE FUNCTION audit_logs_default_actor_type() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."actor_type" IS NULL THEN
    NEW."actor_type" := CASE WHEN NEW."actor_id" IS NOT NULL THEN 'USER'::"ActorType" ELSE 'SYSTEM'::"ActorType" END;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER audit_logs_actor_type BEFORE INSERT ON "audit_logs" FOR EACH ROW EXECUTE FUNCTION audit_logs_default_actor_type();

-- ---------- foreign keys ----------
ALTER TABLE "users" ADD CONSTRAINT "users_preferred_oem_id_fkey" FOREIGN KEY ("preferred_oem_id") REFERENCES "oems"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_api_client_id_fkey" FOREIGN KEY ("api_client_id") REFERENCES "api_clients"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "booking_stages" ADD CONSTRAINT "booking_stages_booking_id_fkey" FOREIGN KEY ("booking_id") REFERENCES "bookings"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_oem_id_fkey" FOREIGN KEY ("oem_id") REFERENCES "oems"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "invoice_counters" ADD CONSTRAINT "invoice_counters_oem_id_fkey" FOREIGN KEY ("oem_id") REFERENCES "oems"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "oems" ADD CONSTRAINT "oems_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "oem_dealers" ADD CONSTRAINT "oem_dealers_oem_id_fkey" FOREIGN KEY ("oem_id") REFERENCES "oems"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "oem_dealers" ADD CONSTRAINT "oem_dealers_dealer_id_fkey" FOREIGN KEY ("dealer_id") REFERENCES "dealers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "oem_charger_skus" ADD CONSTRAINT "oem_charger_skus_oem_id_fkey" FOREIGN KEY ("oem_id") REFERENCES "oems"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "oem_charger_skus" ADD CONSTRAINT "oem_charger_skus_charger_sku_id_fkey" FOREIGN KEY ("charger_sku_id") REFERENCES "charger_skus"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "oem_pricing" ADD CONSTRAINT "oem_pricing_oem_id_fkey" FOREIGN KEY ("oem_id") REFERENCES "oems"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "user_oem_access" ADD CONSTRAINT "user_oem_access_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "user_oem_access" ADD CONSTRAINT "user_oem_access_oem_id_fkey" FOREIGN KEY ("oem_id") REFERENCES "oems"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "api_clients" ADD CONSTRAINT "api_clients_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_api_client_id_fkey" FOREIGN KEY ("api_client_id") REFERENCES "api_clients"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "idempotency_keys" ADD CONSTRAINT "idempotency_keys_api_client_id_fkey" FOREIGN KEY ("api_client_id") REFERENCES "api_clients"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "outbound_webhooks" ADD CONSTRAINT "outbound_webhooks_api_client_id_fkey" FOREIGN KEY ("api_client_id") REFERENCES "api_clients"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "outbound_webhook_deliveries" ADD CONSTRAINT "outbound_webhook_deliveries_webhook_id_fkey" FOREIGN KEY ("webhook_id") REFERENCES "outbound_webhooks"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "follow_ups" ADD CONSTRAINT "follow_ups_booking_id_fkey" FOREIGN KEY ("booking_id") REFERENCES "bookings"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "commissionings" ADD CONSTRAINT "commissionings_booking_id_fkey" FOREIGN KEY ("booking_id") REFERENCES "bookings"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

INSERT INTO "audit_logs" ("id", "action", "entity_type", "entity_id", "after", "created_at")
VALUES (gen_random_uuid(), 'SCHEMA_MIGRATED', 'system', '20261202100000_multi_oem_phase1',
        jsonb_build_object('bookings', (SELECT count(*) FROM "bookings"), 'oemDealers', (SELECT count(*) FROM "oem_dealers"),
                           'oemChargerSkus', (SELECT count(*) FROM "oem_charger_skus"),
                           'actor', jsonb_build_object('type', 'system', 'migration', '20261202100000_multi_oem_phase1')), now());
