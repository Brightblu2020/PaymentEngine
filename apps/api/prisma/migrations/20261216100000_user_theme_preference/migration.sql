-- Step 7c: a user's own theme choice. Nullable (null = never chosen); no existing row changes.

-- CreateEnum
CREATE TYPE "ThemePreference" AS ENUM ('LIGHT', 'DARK', 'SYSTEM');

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "theme_preference" "ThemePreference";

