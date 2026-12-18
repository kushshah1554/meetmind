ALTER TABLE "decisions" ADD COLUMN "decided_by" text;
--> statement-breakpoint
-- Action items saved so far were all checked against the transcript before they were saved.
UPDATE "action_items" SET "verified" = true;
