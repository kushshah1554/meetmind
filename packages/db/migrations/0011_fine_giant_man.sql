ALTER TYPE "public"."meeting_status" ADD VALUE 'transcribed' BEFORE 'ready';--> statement-breakpoint
ALTER TYPE "public"."meeting_status" ADD VALUE 'analyzing' BEFORE 'ready';--> statement-breakpoint
ALTER TABLE "summaries" DROP CONSTRAINT "summaries_meetingId_unique";--> statement-breakpoint
ALTER TABLE "action_items" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "decisions" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "processing_jobs" ADD COLUMN "version" integer;--> statement-breakpoint
ALTER TABLE "summaries" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "summaries" ADD CONSTRAINT "summaries_meetingId_version_unique" UNIQUE("meeting_id","version");