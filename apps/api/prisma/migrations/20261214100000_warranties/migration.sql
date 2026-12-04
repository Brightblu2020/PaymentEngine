-- Step 7b: warranty tracker. A new table only; no Tata Power table or column is touched.
-- bb_app gets its grants from the default privileges (migration 20261127160000).

-- CreateEnum
CREATE TYPE "WarrantySource" AS ENUM ('COMMISSIONING', 'MANUAL');

-- CreateTable
CREATE TABLE "warranties" (
    "id" UUID NOT NULL,
    "public_id" TEXT NOT NULL DEFAULT gen_public_id('wty'::text),
    "booking_id" UUID NOT NULL,
    "oem_id" UUID NOT NULL,
    "dealer_id" UUID NOT NULL,
    "charger_sku_id" UUID NOT NULL,
    "serial_number" TEXT,
    "source" "WarrantySource" NOT NULL,
    "commissioning_id" UUID,
    "commissioned_on" DATE NOT NULL,
    "warranty_period_days" INTEGER NOT NULL,
    "start_date" DATE NOT NULL,
    "end_date" DATE NOT NULL,
    "created_by" UUID,
    "updated_by" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "warranties_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "warranties_public_id_key" ON "warranties"("public_id");

-- CreateIndex
CREATE UNIQUE INDEX "warranties_booking_id_key" ON "warranties"("booking_id");

-- CreateIndex
CREATE INDEX "warranties_oem_id_idx" ON "warranties"("oem_id");

-- CreateIndex
CREATE INDEX "warranties_dealer_id_idx" ON "warranties"("dealer_id");

-- CreateIndex
CREATE INDEX "warranties_charger_sku_id_idx" ON "warranties"("charger_sku_id");

-- CreateIndex
CREATE INDEX "warranties_end_date_idx" ON "warranties"("end_date");

-- CreateIndex
CREATE INDEX "warranties_serial_number_trgm" ON "warranties" USING GIN ("serial_number" gin_trgm_ops);

-- AddForeignKey
ALTER TABLE "warranties" ADD CONSTRAINT "warranties_booking_id_fkey" FOREIGN KEY ("booking_id") REFERENCES "bookings"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "warranties" ADD CONSTRAINT "warranties_oem_id_fkey" FOREIGN KEY ("oem_id") REFERENCES "oems"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "warranties" ADD CONSTRAINT "warranties_dealer_id_fkey" FOREIGN KEY ("dealer_id") REFERENCES "dealers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "warranties" ADD CONSTRAINT "warranties_charger_sku_id_fkey" FOREIGN KEY ("charger_sku_id") REFERENCES "charger_skus"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "warranties" ADD CONSTRAINT "warranties_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "warranties" ADD CONSTRAINT "warranties_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

