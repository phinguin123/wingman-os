-- Several "me" profiles; each contact can be assigned one.
CREATE SEQUENCE "MyProfile_id_seq" OWNED BY "MyProfile"."id";
SELECT setval('"MyProfile_id_seq"', GREATEST((SELECT COALESCE(MAX("id"), 0) FROM "MyProfile"), 1));
ALTER TABLE "MyProfile" ALTER COLUMN "id" SET DEFAULT nextval('"MyProfile_id_seq"');

ALTER TABLE "MyProfile"
  ADD COLUMN "label" TEXT NOT NULL DEFAULT 'Main',
  ADD COLUMN "isDefault" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "mirrorPastMessages" BOOLEAN NOT NULL DEFAULT true;
UPDATE "MyProfile" SET "isDefault" = true WHERE "id" = (SELECT MIN("id") FROM "MyProfile");

ALTER TABLE "Contact" ADD COLUMN "profileId" INTEGER;
CREATE INDEX "Contact_profileId_idx" ON "Contact"("profileId");
ALTER TABLE "Contact" ADD CONSTRAINT "Contact_profileId_fkey"
  FOREIGN KEY ("profileId") REFERENCES "MyProfile"("id") ON DELETE SET NULL ON UPDATE CASCADE;
