-- CreateEnum
CREATE TYPE "ReconRunType" AS ENUM ('AUTO', 'MANUAL');

-- CreateEnum
CREATE TYPE "ReconItemStatus" AS ENUM ('OPEN', 'RESOLVED');

-- AlterTable
ALTER TABLE "payments" ADD COLUMN     "settlement_id" TEXT;

-- AlterTable
ALTER TABLE "invoices" ADD COLUMN     "format_version" INTEGER NOT NULL DEFAULT 1;

-- CreateTable
CREATE TABLE "settings_history" (
    "id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "old_value" JSONB,
    "new_value" JSONB NOT NULL,
    "changed_by" UUID,
    "changed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "settings_history_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reconciliation_runs" (
    "id" UUID NOT NULL,
    "type" "ReconRunType" NOT NULL,
    "period_from" TIMESTAMPTZ(6) NOT NULL,
    "period_to" TIMESTAMPTZ(6) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'RUNNING',
    "matched" INTEGER NOT NULL DEFAULT 0,
    "mismatched" INTEGER NOT NULL DEFAULT 0,
    "auto_resolved" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "run_by" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMPTZ(6),

    CONSTRAINT "reconciliation_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reconciliation_items" (
    "id" UUID NOT NULL,
    "run_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "booking_id" TEXT,
    "razorpay_id" TEXT,
    "expected" JSONB,
    "actual" JSONB,
    "status" "ReconItemStatus" NOT NULL DEFAULT 'OPEN',
    "resolved_by" UUID,
    "note" TEXT,
    "resolved_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "reconciliation_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "razorpay_settlements" (
    "id" TEXT NOT NULL,
    "amount_paise" BIGINT NOT NULL,
    "fees_paise" BIGINT NOT NULL DEFAULT 0,
    "tax_paise" BIGINT NOT NULL DEFAULT 0,
    "utr" TEXT,
    "status" TEXT NOT NULL,
    "settled_at" TIMESTAMPTZ(6),
    "fetched_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "razorpay_settlements_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "settings_history_key_changed_at_idx" ON "settings_history"("key", "changed_at");

-- CreateIndex
CREATE INDEX "reconciliation_runs_created_at_idx" ON "reconciliation_runs"("created_at");

-- CreateIndex
CREATE INDEX "reconciliation_items_status_kind_idx" ON "reconciliation_items"("status", "kind");

-- CreateIndex
CREATE INDEX "razorpay_settlements_settled_at_idx" ON "razorpay_settlements"("settled_at");

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_settlement_id_fkey" FOREIGN KEY ("settlement_id") REFERENCES "razorpay_settlements"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "settings_history" ADD CONSTRAINT "settings_history_changed_by_fkey" FOREIGN KEY ("changed_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reconciliation_runs" ADD CONSTRAINT "reconciliation_runs_run_by_fkey" FOREIGN KEY ("run_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reconciliation_items" ADD CONSTRAINT "reconciliation_items_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "reconciliation_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reconciliation_items" ADD CONSTRAINT "reconciliation_items_resolved_by_fkey" FOREIGN KEY ("resolved_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- ---------------------------------------------------------------------------
-- audit_logs is append-only (CLAUDE.md). Two layers:
-- 1) A trigger rejects UPDATE and DELETE for every role.
-- 2) The app connects as bb_app, which has INSERT/SELECT only on audit_logs.
--    bb_app is created here without a password (NOLOGIN); `npm run db:app-role`
--    sets its password from APP_DB_PASSWORD and enables LOGIN.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION audit_logs_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only: % is not allowed', TG_OP USING ERRCODE = 'insufficient_privilege';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER audit_logs_no_update_delete
  BEFORE UPDATE OR DELETE ON "audit_logs"
  FOR EACH ROW EXECUTE FUNCTION audit_logs_append_only();

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'bb_app') THEN
    CREATE ROLE bb_app NOLOGIN;
  END IF;
END
$$;

GRANT USAGE ON SCHEMA public TO bb_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO bb_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO bb_app;
REVOKE UPDATE, DELETE, TRUNCATE ON "audit_logs" FROM bb_app;
-- Tables created by later migrations get the same grants automatically.
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO bb_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO bb_app;
