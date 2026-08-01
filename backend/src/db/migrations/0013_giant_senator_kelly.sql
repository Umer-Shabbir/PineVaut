DROP INDEX "chunks_key_idx";--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "data_key_sealed" text NOT NULL;--> statement-breakpoint
ALTER TABLE "chunks" DROP COLUMN "key_id";