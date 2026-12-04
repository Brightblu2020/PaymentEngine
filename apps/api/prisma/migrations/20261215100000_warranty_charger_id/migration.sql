-- Step 7b follow-up: the commissioned charger ID on each booking's warranty. New nullable column on warranties only.

-- AlterTable
ALTER TABLE "warranties" ADD COLUMN     "charger_id" TEXT;

-- CreateIndex
CREATE INDEX "warranties_charger_id_trgm" ON "warranties" USING GIN ("charger_id" gin_trgm_ops);

