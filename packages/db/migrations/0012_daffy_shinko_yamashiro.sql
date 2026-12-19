CREATE TYPE "public"."chunk_kind" AS ENUM('transcript', 'summary', 'decision', 'action');--> statement-breakpoint
ALTER TABLE "retrieval_chunks" ADD COLUMN "kind" "chunk_kind" NOT NULL;--> statement-breakpoint
ALTER TABLE "retrieval_chunks" ADD COLUMN "action_item_id" uuid;--> statement-breakpoint
ALTER TABLE "retrieval_chunks" ADD COLUMN "embedding_model" text NOT NULL;--> statement-breakpoint
ALTER TABLE "retrieval_chunks" ADD COLUMN "speakers" text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "retrieval_chunks" ADD COLUMN "meeting_date" date NOT NULL;--> statement-breakpoint
ALTER TABLE "retrieval_chunks" ADD CONSTRAINT "retrieval_chunks_action_item_id_action_items_id_fk" FOREIGN KEY ("action_item_id") REFERENCES "public"."action_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "retrieval_chunks_action_item_id_index" ON "retrieval_chunks" USING btree ("action_item_id");--> statement-breakpoint
CREATE INDEX "retrieval_chunks_embedding_index" ON "retrieval_chunks" USING hnsw ("embedding" vector_cosine_ops);