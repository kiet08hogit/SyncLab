ALTER TABLE "migration_jobs" ADD COLUMN "accepted_test_failures" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
