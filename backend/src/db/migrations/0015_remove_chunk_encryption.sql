-- Removes chunk-level file encryption (decided with the user, 2026-08-05): files are now written to the
-- pooled Drives exactly as received, never sealed under a per-member data key. Dropping each column also
-- drops what depends on it: `nodes.pending_rekey_from_user_id`'s foreign key and its partial index
-- (`nodes_pending_rekey_idx`) go with the column.
ALTER TABLE "chunks" DROP COLUMN "nonce";--> statement-breakpoint
ALTER TABLE "users" DROP COLUMN "data_key_sealed";--> statement-breakpoint
ALTER TABLE "nodes" DROP COLUMN "pending_rekey_from_user_id";
