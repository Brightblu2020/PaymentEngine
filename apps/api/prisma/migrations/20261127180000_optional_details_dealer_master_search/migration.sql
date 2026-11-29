-- AlterTable
ALTER TABLE "dealers" ADD COLUMN     "city" TEXT,
ADD COLUMN     "oem_id" UUID NOT NULL DEFAULT '00000000-0000-4000-8000-000000000001',
ADD COLUMN     "phone" TEXT,
ADD COLUMN     "pincode" TEXT,
ADD COLUMN     "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- AlterTable
ALTER TABLE "bookings" ADD COLUMN     "oem_id" UUID NOT NULL DEFAULT '00000000-0000-4000-8000-000000000001',
ALTER COLUMN "customer_name" DROP NOT NULL,
ALTER COLUMN "phone" DROP NOT NULL;

-- AlterTable
ALTER TABLE "refunds" ADD COLUMN     "kit_already_paid" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "oems" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "invoice_client_code" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "oems_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dealer_imports" (
    "id" UUID NOT NULL,
    "file_name" TEXT NOT NULL,
    "added" INTEGER NOT NULL DEFAULT 0,
    "updated" INTEGER NOT NULL DEFAULT 0,
    "deactivated" INTEGER NOT NULL DEFAULT 0,
    "rejected" INTEGER NOT NULL DEFAULT 0,
    "deactivate_missing" BOOLEAN NOT NULL DEFAULT false,
    "rejected_rows" JSONB,
    "uploaded_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "dealer_imports_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "oems_code_key" ON "oems"("code");

-- Honda is the only OEM for now; existing dealers and bookings point to it through the column default.
INSERT INTO "oems" ("id", "name", "code", "invoice_client_code", "active")
VALUES ('00000000-0000-4000-8000-000000000001', 'Honda', 'HONDA', 'HD', true)
ON CONFLICT DO NOTHING;

-- CreateIndex
CREATE INDEX "dealer_imports_created_at_idx" ON "dealer_imports"("created_at");

-- AddForeignKey
ALTER TABLE "dealers" ADD CONSTRAINT "dealers_oem_id_fkey" FOREIGN KEY ("oem_id") REFERENCES "oems"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_oem_id_fkey" FOREIGN KEY ("oem_id") REFERENCES "oems"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dealer_imports" ADD CONSTRAINT "dealer_imports_uploaded_by_fkey" FOREIGN KEY ("uploaded_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ---------------------------------------------------------------------------
-- Global search: trigram indexes for "contains" search on names and IDs.
-- CREATE EXTENSION needs a role allowed to create extensions (the DB owner here).
-- ---------------------------------------------------------------------------
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE INDEX "bookings_booking_id_trgm" ON "bookings" USING gin ("booking_id" gin_trgm_ops);
CREATE INDEX "bookings_customer_name_trgm" ON "bookings" USING gin ("customer_name" gin_trgm_ops);
CREATE INDEX "bookings_phone_trgm" ON "bookings" USING gin ("phone" gin_trgm_ops);
CREATE INDEX "dealers_name_trgm" ON "dealers" USING gin ("name" gin_trgm_ops);
CREATE INDEX "dealers_code_trgm" ON "dealers" USING gin ("dealer_code" gin_trgm_ops);
CREATE INDEX "invoices_number_trgm" ON "invoices" USING gin ("invoice_number" gin_trgm_ops);
