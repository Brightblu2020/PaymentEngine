-- Step 5f: charger_skus holds the same data as Firestore charger_master_data (modelCode = sku_code).

ALTER TABLE "charger_skus"
  ADD COLUMN "model_name" TEXT,
  ADD COLUMN "charger_type" TEXT,
  ADD COLUMN "warranty_period_days" INTEGER,
  ADD COLUMN "connectors" JSONB,
  ADD COLUMN "warranty_inclusions" TEXT[] DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "warranty_exclusions" TEXT[] DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "firestore_doc_id" TEXT,
  ADD COLUMN "created_by" UUID,
  ADD COLUMN "updated_by" UUID,
  ADD COLUMN "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- Existing rows (Step 5e): name -> model_name; placeholder values for the new required fields
-- (the Admin corrects them, or the JSON import replaces them).
UPDATE "charger_skus" SET
  "model_name" = "name",
  "charger_type" = 'JOLTHOME',
  "warranty_period_days" = 365,
  "connectors" = '[{"standard":"Type 2","type":"Socket"}]'::jsonb,
  "updated_at" = "created_at";

ALTER TABLE "charger_skus"
  ALTER COLUMN "model_name" SET NOT NULL,
  ALTER COLUMN "charger_type" SET NOT NULL,
  ALTER COLUMN "warranty_period_days" SET NOT NULL,
  ALTER COLUMN "connectors" SET NOT NULL;

DROP INDEX "charger_skus_name_trgm";
ALTER TABLE "charger_skus" DROP COLUMN "name", DROP COLUMN "description", DROP COLUMN "power_kw";
CREATE INDEX "charger_skus_model_name_trgm" ON "charger_skus" USING GIN ("model_name" gin_trgm_ops);

ALTER TABLE "charger_skus" ADD CONSTRAINT "charger_skus_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "charger_skus" ADD CONSTRAINT "charger_skus_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Unused SKUs can now be deleted by the Admin (a SKU used by a booking cannot: FK RESTRICT + API check).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'bb_app') THEN
    GRANT DELETE ON "charger_skus" TO bb_app;
  END IF;
END $$;

INSERT INTO "audit_logs" ("id", "action", "entity_type", "entity_id", "after", "created_at")
SELECT gen_random_uuid(), 'CHARGER_SKU_MIGRATED', 'charger_sku', "id",
       jsonb_build_object('skuCode', "sku_code", 'modelName', "model_name", 'note', 'Placeholder chargerType/warranty/connectors set by migration',
                          'actor', jsonb_build_object('type', 'system', 'migration', '20261201100000_charger_sku_master')),
       now()
FROM "charger_skus";
