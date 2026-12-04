-- Commissioning report v2: data the new report layout needs. All nullable, so old rows and old app versions are unaffected.
ALTER TABLE "commissionings"
  ADD COLUMN "engineer_company" TEXT,
  ADD COLUMN "engineer_employee_id" TEXT,
  ADD COLUMN "customer_entered" JSONB,
  ADD COLUMN "site_lat" DECIMAL(9,6),
  ADD COLUMN "site_lng" DECIMAL(9,6),
  ADD COLUMN "site_accuracy_m" DECIMAL(9,2),
  ADD COLUMN "site_captured_at" TIMESTAMPTZ(6),
  ADD COLUMN "site_address" TEXT,
  ADD COLUMN "site_low_accuracy" BOOLEAN;
