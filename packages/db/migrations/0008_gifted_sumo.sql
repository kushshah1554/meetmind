DROP INDEX "summaries_meeting_id_index";--> statement-breakpoint
ALTER TABLE "summaries" ALTER COLUMN "content" SET DATA TYPE jsonb USING "content"::jsonb;--> statement-breakpoint
ALTER TABLE "summaries" ADD COLUMN "prompt_version" text NOT NULL;--> statement-breakpoint
ALTER TABLE "summaries" ADD CONSTRAINT "summaries_meetingId_unique" UNIQUE("meeting_id");