-- General conversation rules for the AI (all contacts). NULL = never saved: the app uses its starter rules.
ALTER TABLE "AppSettings" ADD COLUMN "conversationRules" TEXT;
