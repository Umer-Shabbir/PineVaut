-- Makes ARCHITECTURE.md §7's redundancy guarantee a database constraint rather than a hope.
--
-- Until now "each chunk lives on REPLICA_COUNT *different* accounts" was enforced only by a
-- read-then-write in addChunkCopy (src/services/storage.ts), whose window is the duration of an
-- 8 MiB Drive upload. Two callers inside that window both pick the same target and both insert,
-- leaving a chunk with two location rows naming one physical Drive — which every count then reports
-- as healthy, so nothing repairs it, and losing that one account loses the file.
--
-- IF THE FIRST STATEMENT FAILS, DO NOT DELETE ROWS TO FORCE IT THROUGH. A duplicate means a chunk
-- really is single-homed while being reported as safe. Re-replicate that chunk onto a genuinely
-- different account first, then re-run. Deleting the row would drop the only record of a stored blob.
CREATE UNIQUE INDEX "chunk_locations_chunk_account_idx" ON "chunk_locations" USING btree ("chunk_id","google_account_id");--> statement-breakpoint
-- Every pool-wide query filters on google_account_id and none could use an index for it: the
-- evacuation preflight and its batches, measureAccountLoad, and the credit-back on delete were each
-- a sequential scan of the whole table.
CREATE INDEX "chunk_locations_account_idx" ON "chunk_locations" USING btree ("google_account_id");
