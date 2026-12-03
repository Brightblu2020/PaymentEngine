-- Step 6e: settlement items, expected settlement dates (T+2) and bank holidays.
-- CreateEnum
CREATE TYPE "SettlementItemType" AS ENUM ('PAYMENT', 'REFUND', 'ADJUSTMENT');

-- AlterTable
ALTER TABLE "payments" ADD COLUMN     "expected_settlement_date" DATE;

-- AlterTable
ALTER TABLE "razorpay_settlements" ADD COLUMN     "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "expected_date" DATE,
ADD COLUMN     "gross_paise" BIGINT NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "settlement_items" (
    "id" UUID NOT NULL,
    "settlement_id" TEXT NOT NULL,
    "type" "SettlementItemType" NOT NULL,
    "entity_id" TEXT NOT NULL,
    "amount_paise" BIGINT NOT NULL,
    "fee_paise" BIGINT NOT NULL DEFAULT 0,
    "tax_paise" BIGINT NOT NULL DEFAULT 0,
    "payment_id" UUID,
    "refund_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "settlement_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bank_holidays" (
    "date" DATE NOT NULL,
    "name" TEXT NOT NULL,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "bank_holidays_pkey" PRIMARY KEY ("date")
);

-- CreateIndex
CREATE INDEX "settlement_items_payment_id_idx" ON "settlement_items"("payment_id");

-- CreateIndex
CREATE INDEX "settlement_items_refund_id_idx" ON "settlement_items"("refund_id");

-- CreateIndex
CREATE UNIQUE INDEX "settlement_items_settlement_id_entity_id_key" ON "settlement_items"("settlement_id", "entity_id");

-- AddForeignKey
ALTER TABLE "settlement_items" ADD CONSTRAINT "settlement_items_settlement_id_fkey" FOREIGN KEY ("settlement_id") REFERENCES "razorpay_settlements"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "settlement_items" ADD CONSTRAINT "settlement_items_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "settlement_items" ADD CONSTRAINT "settlement_items_refund_id_fkey" FOREIGN KEY ("refund_id") REFERENCES "refunds"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bank_holidays" ADD CONSTRAINT "bank_holidays_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Settlements fetched before Step 6e: gross = net + fees + GST on fees.
UPDATE "razorpay_settlements" SET "gross_paise" = "amount_paise" + "fees_paise" + "tax_paise" WHERE "gross_paise" = 0;
