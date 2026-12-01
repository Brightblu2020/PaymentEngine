-- Step 5i phase C: dealer bulk payments (one Razorpay Order for several payment requests).
-- CreateEnum
CREATE TYPE "PaymentBatchStatus" AS ENUM ('CREATED', 'PAID', 'FAILED', 'EXPIRED', 'PARTIALLY_APPLIED');

-- CreateEnum
CREATE TYPE "PaymentBatchItemStatus" AS ENUM ('PENDING', 'APPLIED', 'EXCESS', 'RELEASED');

-- AlterEnum
ALTER TYPE "PaymentChannel" ADD VALUE 'RAZORPAY_ORDER';

-- CreateTable
CREATE TABLE "payment_batches" (
    "id" UUID NOT NULL,
    "public_id" TEXT NOT NULL DEFAULT replace(upper(gen_public_id('btch'::text)), '_', '-'),
    "oem_id" UUID NOT NULL,
    "dealer_id" UUID NOT NULL,
    "created_by_user_id" UUID NOT NULL,
    "total_paise" BIGINT NOT NULL,
    "item_count" INTEGER NOT NULL,
    "razorpay_order_id" TEXT,
    "status" "PaymentBatchStatus" NOT NULL DEFAULT 'CREATED',
    "payment_id" UUID,
    "excess_paise" BIGINT NOT NULL DEFAULT 0,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "paid_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "payment_batches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_batch_items" (
    "id" UUID NOT NULL,
    "batch_id" UUID NOT NULL,
    "payment_request_id" UUID NOT NULL,
    "amount_paise" BIGINT NOT NULL,
    "status" "PaymentBatchItemStatus" NOT NULL DEFAULT 'PENDING',
    "allocation_id" UUID,

    CONSTRAINT "payment_batch_items_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "payment_batches_public_id_key" ON "payment_batches"("public_id");

-- CreateIndex
CREATE UNIQUE INDEX "payment_batches_razorpay_order_id_key" ON "payment_batches"("razorpay_order_id");

-- CreateIndex
CREATE UNIQUE INDEX "payment_batches_payment_id_key" ON "payment_batches"("payment_id");

-- CreateIndex
CREATE INDEX "payment_batches_dealer_id_status_idx" ON "payment_batches"("dealer_id", "status");

-- CreateIndex
CREATE INDEX "payment_batches_status_expires_at_idx" ON "payment_batches"("status", "expires_at");

-- CreateIndex
CREATE INDEX "payment_batches_created_at_idx" ON "payment_batches"("created_at");

-- CreateIndex
CREATE UNIQUE INDEX "payment_batch_items_allocation_id_key" ON "payment_batch_items"("allocation_id");

-- CreateIndex
CREATE INDEX "payment_batch_items_payment_request_id_status_idx" ON "payment_batch_items"("payment_request_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "payment_batch_items_batch_id_payment_request_id_key" ON "payment_batch_items"("batch_id", "payment_request_id");

-- AddForeignKey
ALTER TABLE "payment_batches" ADD CONSTRAINT "payment_batches_oem_id_fkey" FOREIGN KEY ("oem_id") REFERENCES "oems"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_batches" ADD CONSTRAINT "payment_batches_dealer_id_fkey" FOREIGN KEY ("dealer_id") REFERENCES "dealers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_batches" ADD CONSTRAINT "payment_batches_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_batches" ADD CONSTRAINT "payment_batches_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_batch_items" ADD CONSTRAINT "payment_batch_items_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "payment_batches"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_batch_items" ADD CONSTRAINT "payment_batch_items_payment_request_id_fkey" FOREIGN KEY ("payment_request_id") REFERENCES "payment_requests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_batch_items" ADD CONSTRAINT "payment_batch_items_allocation_id_fkey" FOREIGN KEY ("allocation_id") REFERENCES "payment_allocations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

