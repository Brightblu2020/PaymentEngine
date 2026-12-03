-- Step 6e: the Zoho expense for a settlement's Razorpay fees.
-- AlterTable
ALTER TABLE "razorpay_settlements" ADD COLUMN     "zoho_expense_id" TEXT;

