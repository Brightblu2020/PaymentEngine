-- Step 5j: access changes no longer ask for a reason. Existing reasons are kept.
ALTER TABLE "user_permission_overrides" ALTER COLUMN "reason" DROP NOT NULL;
