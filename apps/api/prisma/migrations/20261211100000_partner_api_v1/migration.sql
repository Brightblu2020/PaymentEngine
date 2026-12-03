-- Partner API v1 (Tata Power): case ID, expected delivery date, booking cancel, site readiness, API service users.
-- CreateEnum
CREATE TYPE "BookingStatus" AS ENUM ('ACTIVE', 'CANCELLED');

-- CreateEnum
CREATE TYPE "SiteReadinessStatus" AS ENUM ('OK', 'NG');

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "is_service" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "bookings" ADD COLUMN     "cancel_reason" TEXT,
ADD COLUMN     "cancelled_at" TIMESTAMPTZ(6),
ADD COLUMN     "cancelled_by" UUID,
ADD COLUMN     "case_id" TEXT,
ADD COLUMN     "expected_delivery_date" DATE,
ADD COLUMN     "site_readiness_at" TIMESTAMPTZ(6),
ADD COLUMN     "site_readiness_comments" TEXT,
ADD COLUMN     "site_readiness_received_at" TIMESTAMPTZ(6),
ADD COLUMN     "site_readiness_status" "SiteReadinessStatus",
ADD COLUMN     "status" "BookingStatus" NOT NULL DEFAULT 'ACTIVE';

-- AlterTable
ALTER TABLE "api_clients" ADD COLUMN     "service_user_id" UUID;

-- CreateIndex
CREATE INDEX "bookings_case_id_trgm" ON "bookings" USING GIN ("case_id" gin_trgm_ops);

-- CreateIndex
CREATE UNIQUE INDEX "bookings_oem_id_case_id_key" ON "bookings"("oem_id", "case_id");

-- CreateIndex
CREATE UNIQUE INDEX "api_clients_service_user_id_key" ON "api_clients"("service_user_id");

-- AddForeignKey
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_cancelled_by_fkey" FOREIGN KEY ("cancelled_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "api_clients" ADD CONSTRAINT "api_clients_service_user_id_fkey" FOREIGN KEY ("service_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

