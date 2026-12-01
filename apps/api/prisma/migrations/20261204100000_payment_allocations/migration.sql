-- Step 5i phase B: payment allocations. One captured payment can pay several requests (bulk payment);
-- each paid request is an allocation, and invoices and refunds are per allocation. Existing data is
-- migrated: every captured (or refunded) payment gets one allocation for its own stage and request.

CREATE TABLE "payment_allocations" (
    "id" UUID NOT NULL,
    "public_id" TEXT NOT NULL DEFAULT gen_public_id('alc'::text),
    "payment_id" UUID NOT NULL,
    "payment_request_id" UUID,
    "booking_stage_id" UUID NOT NULL,
    "amount_paise" BIGINT NOT NULL,
    "amount_refunded_paise" BIGINT NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "version" INTEGER NOT NULL DEFAULT 1,
    CONSTRAINT "payment_allocations_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "payment_allocations_public_id_key" ON "payment_allocations"("public_id");
CREATE UNIQUE INDEX "payment_allocations_payment_id_booking_stage_id_key" ON "payment_allocations"("payment_id", "booking_stage_id");
CREATE INDEX "payment_allocations_booking_stage_id_idx" ON "payment_allocations"("booking_stage_id");
CREATE INDEX "payment_allocations_payment_request_id_idx" ON "payment_allocations"("payment_request_id");
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_payment_request_id_fkey" FOREIGN KEY ("payment_request_id") REFERENCES "payment_requests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_booking_stage_id_fkey" FOREIGN KEY ("booking_stage_id") REFERENCES "booking_stages"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- One allocation per existing captured / refunded payment.
INSERT INTO "payment_allocations" ("id", "payment_id", "payment_request_id", "booking_stage_id", "amount_paise", "amount_refunded_paise", "created_at", "updated_at")
SELECT gen_random_uuid(), p."id", p."payment_request_id", p."booking_stage_id", p."amount_paise", p."amount_refunded_paise", COALESCE(p."captured_at", p."created_at"), COALESCE(p."captured_at", p."created_at")
FROM "payments" p
WHERE p."status" <> 'FAILED';

-- A bulk payment has no single stage.
ALTER TABLE "payments" ALTER COLUMN "booking_stage_id" DROP NOT NULL;

-- Invoices: one per allocation (a payment can now have several).
ALTER TABLE "invoices" ADD COLUMN "allocation_id" UUID;
UPDATE "invoices" i SET "allocation_id" = a."id" FROM "payment_allocations" a WHERE a."payment_id" = i."payment_id";
ALTER TABLE "invoices" ALTER COLUMN "allocation_id" SET NOT NULL;
DROP INDEX "invoices_payment_id_key";
CREATE INDEX "invoices_payment_id_idx" ON "invoices"("payment_id");
CREATE UNIQUE INDEX "invoices_allocation_id_key" ON "invoices"("allocation_id");
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_allocation_id_fkey" FOREIGN KEY ("allocation_id") REFERENCES "payment_allocations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Refunds: per allocation (null only for a refund of never-allocated bulk-payment excess).
ALTER TABLE "refunds" ADD COLUMN "allocation_id" UUID;
UPDATE "refunds" r SET "allocation_id" = a."id" FROM "payment_allocations" a WHERE a."payment_id" = r."payment_id";
CREATE INDEX "refunds_allocation_id_idx" ON "refunds"("allocation_id");
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_allocation_id_fkey" FOREIGN KEY ("allocation_id") REFERENCES "payment_allocations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
