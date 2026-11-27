-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "Platform" AS ENUM ('instagram', 'discord', 'kakaotalk');

-- CreateEnum
CREATE TYPE "AutomationMode" AS ENUM ('OFF', 'COPILOT', 'SEMI_AUTO', 'FULL_AUTO');

-- CreateEnum
CREATE TYPE "RelationshipGoal" AS ENUM ('SERIOUS', 'CLOSER', 'CASUAL', 'FRIEND');

-- CreateEnum
CREATE TYPE "Momentum" AS ENUM ('COLD', 'WARMING', 'HOT', 'STALLED');

-- CreateEnum
CREATE TYPE "SpeechLevel" AS ENUM ('JONDAETMAL', 'BANJONDAE', 'BANMAL');

-- CreateEnum
CREATE TYPE "Direction" AS ENUM ('IN', 'OUT');

-- CreateEnum
CREATE TYPE "MessageOrigin" AS ENUM ('CONTACT', 'NATIVE_APP', 'WINGMAN_AUTO', 'WINGMAN_APPROVED', 'WINGMAN_DASHBOARD', 'IMPORT');

-- CreateEnum
CREATE TYPE "RoomKind" AS ENUM ('UNKNOWN', 'DM', 'GROUP', 'MANAGEMENT');

-- CreateEnum
CREATE TYPE "JobStatus" AS ENUM ('DEBOUNCING', 'GENERATING', 'AWAITING_APPROVAL', 'SCHEDULED', 'SENDING', 'SENT', 'CANCELLED', 'SKIPPED', 'FAILED');

-- CreateEnum
CREATE TYPE "JobOrigin" AS ENUM ('AUTO', 'APPROVED', 'DASHBOARD', 'REQUESTED');

-- CreateEnum
CREATE TYPE "MemorySource" AS ENUM ('AUTO', 'MANUAL');

-- CreateTable
CREATE TABLE "AppSettings" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "automationActive" BOOLEAN NOT NULL DEFAULT false,
    "instagramAutoReply" BOOLEAN NOT NULL DEFAULT true,
    "discordAutoReply" BOOLEAN NOT NULL DEFAULT true,
    "takeoverCooldownMin" INTEGER NOT NULL DEFAULT 45,
    "debounceMinSec" INTEGER NOT NULL DEFAULT 15,
    "debounceMaxSec" INTEGER NOT NULL DEFAULT 30,
    "replyDelayMinSec" INTEGER NOT NULL DEFAULT 45,
    "replyDelayMaxSec" INTEGER NOT NULL DEFAULT 240,
    "semiAutoCountdownSec" INTEGER NOT NULL DEFAULT 90,
    "quietHoursEnabled" BOOLEAN NOT NULL DEFAULT true,
    "quietStart" TEXT NOT NULL DEFAULT '01:30',
    "quietEnd" TEXT NOT NULL DEFAULT '09:00',
    "quietMode" TEXT NOT NULL DEFAULT 'delay',
    "monthlyCapUsd" DOUBLE PRECISION NOT NULL DEFAULT 30,
    "usdKrwRate" DOUBLE PRECISION NOT NULL DEFAULT 1400,
    "readOnly" BOOLEAN NOT NULL DEFAULT false,
    "readOnlyReason" TEXT,
    "replyEffort" TEXT NOT NULL DEFAULT 'low',
    "strategyEffort" TEXT NOT NULL DEFAULT 'medium',
    "nightlyHourKst" INTEGER NOT NULL DEFAULT 4,
    "lastNightlyRunDate" TEXT,
    "telegramCopilotAlerts" BOOLEAN NOT NULL DEFAULT true,
    "telegramTakeoverAlerts" BOOLEAN NOT NULL DEFAULT false,
    "historyMessagesForReply" INTEGER NOT NULL DEFAULT 60,
    "strategyCharBudget" INTEGER NOT NULL DEFAULT 120000,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AppSettings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MyProfile" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "name" TEXT NOT NULL DEFAULT '',
    "nickname" TEXT NOT NULL DEFAULT '',
    "age" INTEGER,
    "heightCm" INTEGER,
    "mbti" TEXT NOT NULL DEFAULT '',
    "city" TEXT NOT NULL DEFAULT 'Seoul',
    "neighborhood" TEXT NOT NULL DEFAULT '',
    "job" TEXT NOT NULL DEFAULT '',
    "languages" TEXT NOT NULL DEFAULT 'Korean, English',
    "hobbies" TEXT NOT NULL DEFAULT '',
    "favoriteFoods" TEXT NOT NULL DEFAULT '',
    "favoriteCafes" TEXT NOT NULL DEFAULT '',
    "favoriteGames" TEXT NOT NULL DEFAULT '',
    "weeklySchedule" TEXT NOT NULL DEFAULT '',
    "datingGoals" TEXT NOT NULL DEFAULT '',
    "strengths" TEXT NOT NULL DEFAULT '',
    "blindSpots" TEXT NOT NULL DEFAULT '',
    "voiceSamples" TEXT NOT NULL DEFAULT '',
    "laughStyle" TEXT NOT NULL DEFAULT 'ㅋㅋ',
    "tildeUsage" TEXT NOT NULL DEFAULT 'sometimes',
    "emojiUsage" TEXT NOT NULL DEFAULT 'rarely',
    "typicalBubbleLength" TEXT NOT NULL DEFAULT 'short (3-15 chars), often 2 bubbles',
    "antiSlopRules" TEXT NOT NULL DEFAULT '',
    "extraNotes" TEXT NOT NULL DEFAULT '',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MyProfile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Contact" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "relationshipGoal" "RelationshipGoal" NOT NULL DEFAULT 'CLOSER',
    "momentum" "Momentum" NOT NULL DEFAULT 'WARMING',
    "speechLevel" "SpeechLevel" NOT NULL DEFAULT 'BANMAL',
    "automationMode" "AutomationMode" NOT NULL DEFAULT 'COPILOT',
    "takeoverUntil" TIMESTAMP(3),
    "notes" TEXT NOT NULL DEFAULT '',
    "dossier" TEXT NOT NULL DEFAULT '',
    "strategy" JSONB,
    "strategyUpdatedAt" TIMESTAMP(3),
    "strategyRequestedAt" TIMESTAMP(3),
    "strategyError" TEXT,
    "dossierThroughTs" TIMESTAMP(3),
    "lastInboundAt" TIMESTAMP(3),
    "lastOutboundAt" TIMESTAMP(3),
    "archived" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Contact_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MatrixRoom" (
    "id" TEXT NOT NULL,
    "platform" "Platform",
    "kind" "RoomKind" NOT NULL DEFAULT 'UNKNOWN',
    "displayName" TEXT NOT NULL DEFAULT '',
    "remoteUserId" TEXT,
    "contactId" TEXT,
    "ignored" BOOLEAN NOT NULL DEFAULT false,
    "lastMessageAt" TIMESTAMP(3),
    "lastPreview" TEXT NOT NULL DEFAULT '',
    "backfilled" BOOLEAN NOT NULL DEFAULT false,
    "notifiedNew" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MatrixRoom_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Message" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "roomId" TEXT,
    "contactId" TEXT,
    "platform" "Platform" NOT NULL,
    "direction" "Direction" NOT NULL,
    "origin" "MessageOrigin" NOT NULL,
    "senderName" TEXT NOT NULL DEFAULT '',
    "body" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'text',
    "ts" TIMESTAMP(3) NOT NULL,
    "edited" BOOLEAN NOT NULL DEFAULT false,
    "deleted" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Message_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MemoryItem" (
    "id" TEXT NOT NULL,
    "contactId" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "source" "MemorySource" NOT NULL DEFAULT 'AUTO',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MemoryItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReplyJob" (
    "id" TEXT NOT NULL,
    "contactId" TEXT NOT NULL,
    "roomId" TEXT NOT NULL,
    "platform" "Platform" NOT NULL,
    "mode" "AutomationMode" NOT NULL,
    "origin" "JobOrigin" NOT NULL DEFAULT 'AUTO',
    "status" "JobStatus" NOT NULL,
    "runAt" TIMESTAMP(3),
    "sendAt" TIMESTAMP(3),
    "countdownActive" BOOLEAN NOT NULL DEFAULT false,
    "subtext" JSONB,
    "options" JSONB,
    "recommended" INTEGER,
    "needsHuman" BOOLEAN NOT NULL DEFAULT false,
    "needsHumanReason" TEXT,
    "finalBubbles" JSONB,
    "cancelReason" TEXT,
    "error" TEXT,
    "notifyTelegram" BOOLEAN NOT NULL DEFAULT false,
    "steer" TEXT,
    "telegramMessageId" INTEGER,
    "telegramEditPrompt" INTEGER,
    "sentEventIds" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReplyJob_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UsageLog" (
    "id" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "model" TEXT NOT NULL,
    "purpose" TEXT NOT NULL,
    "contactId" TEXT,
    "inputTokens" INTEGER NOT NULL,
    "outputTokens" INTEGER NOT NULL,
    "cacheCreationTokens" INTEGER NOT NULL,
    "cacheReadTokens" INTEGER NOT NULL,
    "costUsd" DOUBLE PRECISION NOT NULL,
    "stopReason" TEXT,

    CONSTRAINT "UsageLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkerState" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "accessToken" TEXT,
    "deviceId" TEXT,
    "userId" TEXT,
    "nextBatch" TEXT,
    "heartbeatAt" TIMESTAMP(3),
    "matrixOk" BOOLEAN NOT NULL DEFAULT false,
    "lastError" TEXT,
    "telegramOffset" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WorkerState_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "MatrixRoom_contactId_idx" ON "MatrixRoom"("contactId");

-- CreateIndex
CREATE UNIQUE INDEX "Message_eventId_key" ON "Message"("eventId");

-- CreateIndex
CREATE INDEX "Message_contactId_ts_idx" ON "Message"("contactId", "ts");

-- CreateIndex
CREATE INDEX "Message_roomId_ts_idx" ON "Message"("roomId", "ts");

-- CreateIndex
CREATE INDEX "MemoryItem_contactId_idx" ON "MemoryItem"("contactId");

-- CreateIndex
CREATE INDEX "ReplyJob_status_runAt_idx" ON "ReplyJob"("status", "runAt");

-- CreateIndex
CREATE INDEX "ReplyJob_status_sendAt_idx" ON "ReplyJob"("status", "sendAt");

-- CreateIndex
CREATE INDEX "ReplyJob_contactId_status_idx" ON "ReplyJob"("contactId", "status");

-- CreateIndex
CREATE INDEX "UsageLog_createdAt_idx" ON "UsageLog"("createdAt");

-- AddForeignKey
ALTER TABLE "MatrixRoom" ADD CONSTRAINT "MatrixRoom_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Message" ADD CONSTRAINT "Message_roomId_fkey" FOREIGN KEY ("roomId") REFERENCES "MatrixRoom"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Message" ADD CONSTRAINT "Message_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MemoryItem" ADD CONSTRAINT "MemoryItem_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReplyJob" ADD CONSTRAINT "ReplyJob_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UsageLog" ADD CONSTRAINT "UsageLog_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE SET NULL ON UPDATE CASCADE;

