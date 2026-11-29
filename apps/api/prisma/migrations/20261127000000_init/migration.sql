-- CreateEnum
CREATE TYPE "Role" AS ENUM ('ADMIN', 'MANAGER', 'OPERATIONS', 'ACCOUNTANT');

-- CreateEnum
CREATE TYPE "BookingSource" AS ENUM ('MANUAL', 'API');

-- CreateEnum
CREATE TYPE "StageType" AS ENUM ('SURVEY', 'INSTALLATION_KIT');

-- CreateEnum
CREATE TYPE "StageStatus" AS ENUM ('PAUSE', 'INITIATE_SURVEY', 'LOCKED', 'KIT_PAYMENT_PENDING', 'INITIATE_INSTALLATION');

-- CreateEnum
CREATE TYPE "GstMode" AS ENUM ('INCLUSIVE', 'EXCLUSIVE');

-- CreateEnum
CREATE TYPE "PaymentChannel" AS ENUM ('RAZORPAY_LINK', 'RAZORPAY_QR');

-- CreateEnum
CREATE TYPE "PaymentRequestStatus" AS ENUM ('CREATED', 'SENT', 'PAID', 'CANCELLED');

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "role" "Role" NOT NULL,
    "password_hash" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "last_login_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dealers" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "dealer_code" TEXT NOT NULL,
    "emails" TEXT[],
    "gstin" TEXT,
    "billing_address" TEXT,
    "state" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "dealers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bookings" (
    "booking_id" TEXT NOT NULL,
    "customer_name" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "email" TEXT,
    "address" TEXT,
    "city" TEXT,
    "state" TEXT,
    "pincode" TEXT,
    "car_model" TEXT,
    "dealer_id" UUID NOT NULL,
    "source" "BookingSource" NOT NULL DEFAULT 'MANUAL',
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "bookings_pkey" PRIMARY KEY ("booking_id")
);

-- CreateTable
CREATE TABLE "booking_stages" (
    "id" UUID NOT NULL,
    "booking_id" TEXT NOT NULL,
    "stage" "StageType" NOT NULL,
    "status" "StageStatus" NOT NULL,
    "amount_paise" BIGINT NOT NULL,
    "gst_rate" DECIMAL(5,2) NOT NULL DEFAULT 18,
    "gst_mode" "GstMode" NOT NULL DEFAULT 'INCLUSIVE',
    "unlocked_at" TIMESTAMPTZ(6),
    "paid_at" TIMESTAMPTZ(6),

    CONSTRAINT "booking_stages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_requests" (
    "id" UUID NOT NULL,
    "booking_stage_id" UUID NOT NULL,
    "channel" "PaymentChannel" NOT NULL,
    "status" "PaymentRequestStatus" NOT NULL DEFAULT 'CREATED',
    "amount_paise" BIGINT NOT NULL,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_sent_at" TIMESTAMPTZ(6),

    CONSTRAINT "payment_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_logs" (
    "id" UUID NOT NULL,
    "actor_id" UUID,
    "actor_role" "Role",
    "action" TEXT NOT NULL,
    "entity_type" TEXT NOT NULL,
    "entity_id" TEXT,
    "before" JSONB,
    "after" JSONB,
    "ip" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE UNIQUE INDEX "dealers_dealer_code_key" ON "dealers"("dealer_code");

-- CreateIndex
CREATE INDEX "bookings_dealer_id_idx" ON "bookings"("dealer_id");

-- CreateIndex
CREATE UNIQUE INDEX "booking_stages_booking_id_stage_key" ON "booking_stages"("booking_id", "stage");

-- CreateIndex
CREATE INDEX "payment_requests_status_last_sent_at_idx" ON "payment_requests"("status", "last_sent_at");

-- CreateIndex
CREATE INDEX "payment_requests_booking_stage_id_idx" ON "payment_requests"("booking_stage_id");

-- CreateIndex
CREATE INDEX "audit_logs_entity_type_entity_id_idx" ON "audit_logs"("entity_type", "entity_id");

-- CreateIndex
CREATE INDEX "audit_logs_created_at_idx" ON "audit_logs"("created_at");

-- AddForeignKey
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_dealer_id_fkey" FOREIGN KEY ("dealer_id") REFERENCES "dealers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "booking_stages" ADD CONSTRAINT "booking_stages_booking_id_fkey" FOREIGN KEY ("booking_id") REFERENCES "bookings"("booking_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_requests" ADD CONSTRAINT "payment_requests_booking_stage_id_fkey" FOREIGN KEY ("booking_stage_id") REFERENCES "booking_stages"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_requests" ADD CONSTRAINT "payment_requests_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

