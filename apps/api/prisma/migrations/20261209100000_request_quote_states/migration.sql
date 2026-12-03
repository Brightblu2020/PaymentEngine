-- Step 6b: a request can fail at the Zoho quote or the Razorpay link step and be retried.
-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "PaymentRequestStatus" ADD VALUE 'FAILED_QUOTE';
ALTER TYPE "PaymentRequestStatus" ADD VALUE 'FAILED_LINK';

-- AlterTable
ALTER TABLE "payment_requests" ADD COLUMN     "last_error" TEXT;

