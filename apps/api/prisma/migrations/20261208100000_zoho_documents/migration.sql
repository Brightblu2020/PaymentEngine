-- Step 6a: Zoho documents replace the custom invoice series (BB/{CLIENT}/{FY}/{SEQ}).

-- CreateEnum
CREATE TYPE "ZohoDocumentStatus" AS ENUM ('PENDING', 'CREATED', 'FAILED', 'SKIPPED');

-- CreateEnum
CREATE TYPE "ZohoDocumentType" AS ENUM ('QUOTE', 'INVOICE', 'CUSTOMER_PAYMENT', 'SALES_RETURN', 'CREDIT_NOTE', 'CREDIT_NOTE_REFUND');

-- CreateTable
CREATE TABLE "zoho_documents" (
    "id" UUID NOT NULL,
    "public_id" TEXT NOT NULL DEFAULT gen_public_id('zdoc'::text),
    "type" "ZohoDocumentType" NOT NULL,
    "zoho_id" TEXT,
    "zoho_number" TEXT,
    "status" "ZohoDocumentStatus" NOT NULL DEFAULT 'PENDING',
    "zoho_status" TEXT,
    "document_date" DATE,
    "amount_paise" BIGINT NOT NULL,
    "taxable_paise" BIGINT NOT NULL DEFAULT 0,
    "cgst_paise" BIGINT NOT NULL DEFAULT 0,
    "sgst_paise" BIGINT NOT NULL DEFAULT 0,
    "igst_paise" BIGINT NOT NULL DEFAULT 0,
    "pdf_path" TEXT,
    "sha256" TEXT,
    "oem_id" UUID NOT NULL,
    "dealer_id" UUID NOT NULL,
    "booking_id" UUID,
    "booking_stage_id" UUID,
    "payment_request_id" UUID,
    "payment_id" UUID,
    "payment_allocation_id" UUID,
    "refund_id" UUID,
    "parent_document_id" UUID,
    "reference_number" TEXT,
    "raw_response" JSONB,
    "last_error" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "zoho_documents_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "zoho_documents_public_id_key" ON "zoho_documents"("public_id");

-- CreateIndex
CREATE INDEX "zoho_documents_type_payment_allocation_id_idx" ON "zoho_documents"("type", "payment_allocation_id");

-- CreateIndex
CREATE INDEX "zoho_documents_type_payment_request_id_idx" ON "zoho_documents"("type", "payment_request_id");

-- CreateIndex
CREATE INDEX "zoho_documents_refund_id_idx" ON "zoho_documents"("refund_id");

-- CreateIndex
CREATE INDEX "zoho_documents_payment_id_idx" ON "zoho_documents"("payment_id");

-- CreateIndex
CREATE INDEX "zoho_documents_booking_id_idx" ON "zoho_documents"("booking_id");

-- CreateIndex
CREATE INDEX "zoho_documents_document_date_idx" ON "zoho_documents"("document_date");

-- CreateIndex
CREATE INDEX "zoho_documents_created_at_idx" ON "zoho_documents"("created_at");

-- CreateIndex
CREATE INDEX "zoho_documents_number_trgm" ON "zoho_documents" USING GIN ("zoho_number" gin_trgm_ops);

-- CreateIndex
CREATE UNIQUE INDEX "zoho_documents_type_zoho_id_key" ON "zoho_documents"("type", "zoho_id");

-- AddForeignKey
ALTER TABLE "zoho_documents" ADD CONSTRAINT "zoho_documents_oem_id_fkey" FOREIGN KEY ("oem_id") REFERENCES "oems"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "zoho_documents" ADD CONSTRAINT "zoho_documents_dealer_id_fkey" FOREIGN KEY ("dealer_id") REFERENCES "dealers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "zoho_documents" ADD CONSTRAINT "zoho_documents_booking_id_fkey" FOREIGN KEY ("booking_id") REFERENCES "bookings"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "zoho_documents" ADD CONSTRAINT "zoho_documents_booking_stage_id_fkey" FOREIGN KEY ("booking_stage_id") REFERENCES "booking_stages"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "zoho_documents" ADD CONSTRAINT "zoho_documents_payment_request_id_fkey" FOREIGN KEY ("payment_request_id") REFERENCES "payment_requests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "zoho_documents" ADD CONSTRAINT "zoho_documents_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "zoho_documents" ADD CONSTRAINT "zoho_documents_payment_allocation_id_fkey" FOREIGN KEY ("payment_allocation_id") REFERENCES "payment_allocations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "zoho_documents" ADD CONSTRAINT "zoho_documents_refund_id_fkey" FOREIGN KEY ("refund_id") REFERENCES "refunds"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "zoho_documents" ADD CONSTRAINT "zoho_documents_parent_document_id_fkey" FOREIGN KEY ("parent_document_id") REFERENCES "zoho_documents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Move the invoices of the retired custom series into zoho_documents (same ids, so email_logs.invoice_id
-- still points at them). Their old number is kept in raw_response; zoho_number stays null.
INSERT INTO "zoho_documents" (
  "id", "public_id", "type", "zoho_id", "zoho_number", "status", "document_date",
  "amount_paise", "taxable_paise", "cgst_paise", "sgst_paise", "igst_paise", "pdf_path", "sha256",
  "oem_id", "dealer_id", "booking_id", "booking_stage_id", "payment_request_id", "payment_id", "payment_allocation_id",
  "reference_number", "raw_response", "last_error", "created_at", "updated_at", "version")
SELECT
  i."id", i."public_id", 'INVOICE', i."zoho_invoice_id", NULL, i."status"::text::"ZohoDocumentStatus",
  (i."created_at" AT TIME ZONE 'Asia/Kolkata')::date,
  i."total", i."taxable", i."cgst", i."sgst", i."igst", i."pdf_path", i."pdf_sha256",
  i."oem_id", i."dealer_id", bs."booking_id", i."booking_stage_id", a."payment_request_id", i."payment_id", i."allocation_id",
  pr."public_id",
  jsonb_build_object('migratedFrom', 'invoices', 'legacyInvoiceNumber', i."invoice_number", 'fy', i."fy", 'seq', i."seq", 'formatVersion', i."format_version"),
  i."last_error", i."created_at", i."updated_at", i."version"
FROM "invoices" i
JOIN "booking_stages" bs ON bs."id" = i."booking_stage_id"
JOIN "payment_allocations" a ON a."id" = i."allocation_id"
LEFT JOIN "payment_requests" pr ON pr."id" = a."payment_request_id";

-- The per-OEM invoice numbering permission goes with the numbering (role defaults and overrides cascade).
DELETE FROM "permissions" WHERE "key" = 'settings.invoice_format';
UPDATE "users" SET "permissions_version" = "permissions_version" + 1;

-- DropForeignKey
ALTER TABLE "invoices" DROP CONSTRAINT "invoices_oem_id_fkey";

-- DropForeignKey
ALTER TABLE "invoices" DROP CONSTRAINT "invoices_booking_stage_id_fkey";

-- DropForeignKey
ALTER TABLE "invoices" DROP CONSTRAINT "invoices_payment_id_fkey";

-- DropForeignKey
ALTER TABLE "invoices" DROP CONSTRAINT "invoices_allocation_id_fkey";

-- DropForeignKey
ALTER TABLE "invoices" DROP CONSTRAINT "invoices_dealer_id_fkey";

-- DropForeignKey
ALTER TABLE "invoice_counters" DROP CONSTRAINT "invoice_counters_oem_id_fkey";

-- DropForeignKey
ALTER TABLE "oem_invoice_settings" DROP CONSTRAINT "oem_invoice_settings_oem_id_fkey";

-- DropTable
DROP TABLE "invoices";

-- DropTable
DROP TABLE "invoice_counters";

-- DropTable
DROP TABLE "oem_invoice_settings";

-- DropEnum
DROP TYPE "InvoiceStatus";

