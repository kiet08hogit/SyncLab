ALTER TABLE "migration_jobs" ADD COLUMN "run_token" UUID, ADD COLUMN "attempts_started" INTEGER NOT NULL DEFAULT 0, ADD COLUMN "publication_pending" BOOLEAN NOT NULL DEFAULT false;
