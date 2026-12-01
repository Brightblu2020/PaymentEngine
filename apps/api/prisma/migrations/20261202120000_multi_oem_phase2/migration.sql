-- Step 5g (phase 2): dealer codes live only per OEM; bookings must use a dealer linked to their OEM.

-- Catch up rows written by the phase-1 app (dealers/SKUs created after the phase-1 backfill).
INSERT INTO "oem_dealers" ("id", "oem_id", "dealer_id", "oem_dealer_code", "active")
SELECT gen_random_uuid(), d."oem_id", d."id", d."dealer_code", d."active" FROM "dealers" d
WHERE NOT EXISTS (SELECT 1 FROM "oem_dealers" od WHERE od."dealer_id" = d."id" AND od."oem_id" = d."oem_id")
ON CONFLICT DO NOTHING;
INSERT INTO "oem_dealers" ("id", "oem_id", "dealer_id", "oem_dealer_code", "active")
SELECT DISTINCT ON (b."oem_id", b."dealer_id") gen_random_uuid(), b."oem_id", b."dealer_id", d."dealer_code", d."active"
FROM "bookings" b JOIN "dealers" d ON d."id" = b."dealer_id"
WHERE NOT EXISTS (SELECT 1 FROM "oem_dealers" od WHERE od."dealer_id" = b."dealer_id" AND od."oem_id" = b."oem_id")
ON CONFLICT DO NOTHING;
INSERT INTO "oem_charger_skus" ("id", "oem_id", "charger_sku_id", "active")
SELECT DISTINCT ON (b."oem_id", b."charger_sku_id") gen_random_uuid(), b."oem_id", b."charger_sku_id", true FROM "bookings" b
WHERE NOT EXISTS (SELECT 1 FROM "oem_charger_skus" x WHERE x."oem_id" = b."oem_id" AND x."charger_sku_id" = b."charger_sku_id")
ON CONFLICT DO NOTHING;

-- Stop if a booking's dealer is still not linked to its OEM (would break the new foreign key).
DO $$
DECLARE n bigint;
BEGIN
  SELECT count(*) INTO n FROM "bookings" b WHERE NOT EXISTS (SELECT 1 FROM "oem_dealers" od WHERE od."oem_id" = b."oem_id" AND od."dealer_id" = b."dealer_id");
  IF n > 0 THEN RAISE EXCEPTION 'Step 5g phase 2: % booking(s) use a dealer not linked to their OEM', n; END IF;
END $$;

-- Dealer uploads are per OEM; earlier uploads were Honda's.
ALTER TABLE "dealer_imports" ADD COLUMN "linked" INTEGER NOT NULL DEFAULT 0, ADD COLUMN "oem_id" UUID;
UPDATE "dealer_imports" SET "oem_id" = '00000000-0000-4000-8000-000000000001';
ALTER TABLE "dealer_imports" ALTER COLUMN "oem_id" SET NOT NULL;
ALTER TABLE "dealer_imports" ADD CONSTRAINT "dealer_imports_oem_id_fkey" FOREIGN KEY ("oem_id") REFERENCES "oems"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Drop the per-dealer code and OEM (now in oem_dealers).
ALTER TABLE "dealers" DROP CONSTRAINT "dealers_oem_id_fkey";
DROP INDEX "dealers_code_trgm";
DROP INDEX "dealers_dealer_code_key";
ALTER TABLE "dealers" DROP COLUMN "dealer_code", DROP COLUMN "oem_id";
CREATE INDEX "oem_dealers_code_trgm" ON "oem_dealers" USING GIN ("oem_dealer_code" gin_trgm_ops);

ALTER TABLE "bookings" ADD CONSTRAINT "bookings_oem_id_dealer_id_fkey" FOREIGN KEY ("oem_id", "dealer_id") REFERENCES "oem_dealers"("oem_id", "dealer_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

INSERT INTO "audit_logs" ("id", "action", "entity_type", "entity_id", "after", "created_at")
VALUES (gen_random_uuid(), 'SCHEMA_MIGRATED', 'system', '20261202120000_multi_oem_phase2',
        jsonb_build_object('oemDealers', (SELECT count(*) FROM "oem_dealers"), 'actor', jsonb_build_object('type', 'system', 'migration', '20261202120000_multi_oem_phase2')), now());
