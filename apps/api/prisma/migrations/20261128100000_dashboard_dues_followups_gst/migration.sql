-- CreateEnum
CREATE TYPE "FollowUpType" AS ENUM ('CALL', 'WHATSAPP', 'EMAIL', 'VISIT', 'RESEND');

-- CreateTable
CREATE TABLE "follow_ups" (
    "id" UUID NOT NULL,
    "dealer_id" UUID NOT NULL,
    "booking_id" TEXT,
    "payment_request_id" UUID,
    "type" "FollowUpType" NOT NULL,
    "note" TEXT,
    "next_follow_up_date" DATE,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "follow_ups_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "follow_ups_dealer_id_created_at_idx" ON "follow_ups"("dealer_id", "created_at");

-- CreateIndex
CREATE INDEX "follow_ups_next_follow_up_date_idx" ON "follow_ups"("next_follow_up_date");

-- CreateIndex
CREATE INDEX "bookings_created_at_idx" ON "bookings"("created_at");

-- CreateIndex
CREATE INDEX "payment_requests_status_created_at_idx" ON "payment_requests"("status", "created_at");

-- CreateIndex
CREATE INDEX "payments_captured_at_idx" ON "payments"("captured_at");

-- CreateIndex
CREATE INDEX "refunds_processed_at_idx" ON "refunds"("processed_at");

-- AddForeignKey
ALTER TABLE "follow_ups" ADD CONSTRAINT "follow_ups_dealer_id_fkey" FOREIGN KEY ("dealer_id") REFERENCES "dealers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "follow_ups" ADD CONSTRAINT "follow_ups_booking_id_fkey" FOREIGN KEY ("booking_id") REFERENCES "bookings"("booking_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "follow_ups" ADD CONSTRAINT "follow_ups_payment_request_id_fkey" FOREIGN KEY ("payment_request_id") REFERENCES "payment_requests"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "follow_ups" ADD CONSTRAINT "follow_ups_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Company GST details now live in settings (replaces the COMPANY_STATE env variable).
-- Option A: start with state code 27 (Maharashtra, the old COMPANY_STATE default) until an Admin
-- enters the real company GSTIN in Settings > GST & Company.
INSERT INTO "settings" ("key", "value", "version", "updated_at")
VALUES ('company', '{"legalName":"","tradeName":"","gstin":"","pan":"","address":"","city":"","pincode":"","stateCode":"27","stateName":"Maharashtra","email":"","phone":""}', 1, now())
ON CONFLICT ("key") DO NOTHING;
