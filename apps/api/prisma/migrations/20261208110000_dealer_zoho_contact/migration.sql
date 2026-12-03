-- Step 6a: each dealer gets a Zoho Books contact; payment requests need it.
-- CreateEnum
CREATE TYPE "ZohoSyncStatus" AS ENUM ('NOT_SYNCED', 'SYNCED', 'FAILED');

-- AlterTable
ALTER TABLE "dealers" ADD COLUMN     "zoho_contact_id" TEXT,
ADD COLUMN     "zoho_sync_error" TEXT,
ADD COLUMN     "zoho_sync_status" "ZohoSyncStatus" NOT NULL DEFAULT 'NOT_SYNCED',
ADD COLUMN     "zoho_synced_at" TIMESTAMPTZ(6);

