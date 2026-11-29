-- CreateEnum
CREATE TYPE "CommissioningStatus" AS ENUM ('DRAFT', 'SUBMITTED', 'COMPLETED', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "CommissioningPhotoType" AS ENUM ('EARTHING_PIT', 'INPUT_TERMINAL', 'SERIAL_PLATE', 'CHARGER_FRONT', 'OTHER');

-- CreateEnum
CREATE TYPE "SerialSource" AS ENUM ('BLE', 'MANUAL');

-- CreateTable
CREATE TABLE "commissionings" (
    "id" UUID NOT NULL,
    "client_id" TEXT NOT NULL,
    "booking_id" TEXT NOT NULL,
    "status" "CommissioningStatus" NOT NULL DEFAULT 'DRAFT',
    "engineer_name" TEXT NOT NULL,
    "engineer_mobile" TEXT NOT NULL,
    "device_id" TEXT NOT NULL,
    "app_version" TEXT NOT NULL,
    "charger_ble_name" TEXT,
    "charger_id" TEXT,
    "charger_serial" TEXT,
    "serial_source" "SerialSource",
    "sku" TEXT,
    "model" TEXT,
    "phase" TEXT,
    "firmware_version" TEXT,
    "charge_box_firmware" TEXT,
    "voltage_l1" DECIMAL(7,2),
    "voltage_l2" DECIMAL(7,2),
    "voltage_l3" DECIMAL(7,2),
    "current_l1" DECIMAL(7,2),
    "current_l2" DECIMAL(7,2),
    "current_l3" DECIMAL(7,2),
    "charger_state" TEXT,
    "error_code" TEXT,
    "warranty_start_date" DATE,
    "wifi_enabled" BOOLEAN,
    "wifi_ssid" TEXT,
    "network_type" TEXT,
    "rfid_cards" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "ne_voltage" DECIMAL(7,2),
    "raw_readings" JSONB,
    "checks" JSONB,
    "gps_lat" DECIMAL(9,6),
    "gps_lng" DECIMAL(9,6),
    "report_number" TEXT,
    "report_pdf_path" TEXT,
    "report_sha256" TEXT,
    "failure_reason" TEXT,
    "started_at" TIMESTAMPTZ(6),
    "submitted_at" TIMESTAMPTZ(6),
    "completed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "commissionings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "commissioning_photos" (
    "id" UUID NOT NULL,
    "commissioning_id" UUID NOT NULL,
    "type" "CommissioningPhotoType" NOT NULL,
    "file_path" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "mime" TEXT NOT NULL,
    "captured_at" TIMESTAMPTZ(6),
    "gps_lat" DECIMAL(9,6),
    "gps_lng" DECIMAL(9,6),
    "gps_accuracy_m" DECIMAL(8,2),
    "uploaded_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "commissioning_photos_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "commissioning_counters" (
    "fy" TEXT NOT NULL,
    "last_seq" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "commissioning_counters_pkey" PRIMARY KEY ("fy")
);

-- CreateIndex
CREATE UNIQUE INDEX "commissionings_client_id_key" ON "commissionings"("client_id");

-- CreateIndex
CREATE UNIQUE INDEX "commissionings_report_number_key" ON "commissionings"("report_number");

-- CreateIndex
CREATE INDEX "commissionings_booking_id_idx" ON "commissionings"("booking_id");

-- CreateIndex
CREATE INDEX "commissionings_charger_serial_idx" ON "commissionings"("charger_serial");

-- CreateIndex
CREATE INDEX "commissionings_device_id_idx" ON "commissionings"("device_id");

-- CreateIndex
CREATE INDEX "commissioning_photos_commissioning_id_idx" ON "commissioning_photos"("commissioning_id");

-- AddForeignKey
ALTER TABLE "commissionings" ADD CONSTRAINT "commissionings_booking_id_fkey" FOREIGN KEY ("booking_id") REFERENCES "bookings"("booking_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commissioning_photos" ADD CONSTRAINT "commissioning_photos_commissioning_id_fkey" FOREIGN KEY ("commissioning_id") REFERENCES "commissionings"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- One active commissioning per booking. Prisma cannot express a partial unique index, so it is raw
-- SQL only (see the comment on model Commissioning in schema.prisma). FAILED and CANCELLED rows do
-- not count, so a booking can be commissioned again after a failed or cancelled attempt.
CREATE UNIQUE INDEX "commissionings_one_active_per_booking" ON "commissionings"("booking_id") WHERE "status" IN ('DRAFT', 'SUBMITTED', 'COMPLETED');

-- App role grants. The default privileges from 20261127160000 already cover new tables; these
-- explicit grants keep it working if a migration is ever run by a different owner role.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'bb_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "commissionings", "commissioning_photos", "commissioning_counters" TO bb_app;
  END IF;
END
$$;

-- Mobile app config (Settings key commissioning_config, Admin-managed). SKUs are placeholders.
INSERT INTO "settings" ("key", "value", "version", "updated_at")
VALUES ('commissioning_config', '{"minAppVersion":"1.0.0","voltageRange":{"min":207,"max":253},"neLimitV":2.0,"skus":[{"code":"JH7-HONDA-SP","label":"Jolt Home 7 kW, Honda, single phase","models":["JOLTHOME7"]},{"code":"JH7-HONDA-SP-W","label":"Jolt Home 7 kW, Honda, single phase, Wi-Fi","models":["JOLTHOME7"]},{"code":"JH11-HONDA-TP","label":"Jolt Home 11 kW, Honda, three phase","models":["JOLTHOME11"]},{"code":"JH22-HONDA-TP","label":"Jolt Home 22 kW, Honda, three phase","models":["JOLTHOME22"]}],"photoRules":{"maxBytes":2097152}}', 1, now())
ON CONFLICT ("key") DO NOTHING;
