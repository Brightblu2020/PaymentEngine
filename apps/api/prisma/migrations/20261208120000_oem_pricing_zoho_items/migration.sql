-- Step 6a: a Zoho Books item per stage in each OEM's pricing.
-- AlterTable
ALTER TABLE "oem_pricing" ADD COLUMN     "kit_zoho_item_id" TEXT,
ADD COLUMN     "survey_zoho_item_id" TEXT;

