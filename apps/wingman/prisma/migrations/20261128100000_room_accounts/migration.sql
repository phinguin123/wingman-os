-- Which of my Instagram (or other bridge) logins each chat belongs to.
ALTER TABLE "MatrixRoom" ADD COLUMN "accountId" TEXT;
ALTER TABLE "MatrixRoom" ADD COLUMN "accountName" TEXT NOT NULL DEFAULT '';
ALTER TABLE "WorkerState" ADD COLUMN "bridgeAccounts" JSONB;
