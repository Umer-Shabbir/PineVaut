ALTER TABLE "jobs" ADD COLUMN "user_id" text;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "jobs_user_idx" ON "jobs" USING btree ("user_id","updated_at");--> statement-breakpoint
-- Hand-added backfill (the generated migration is the three statements above).
--
-- `/api/jobs` scopes to the session through this column from now on, so every existing row needs it or
-- it silently disappears from the member's activity panel the moment this deploys. The owner is already
-- recorded one join away, on the node the job belongs to. Rows whose node has already gone cannot be
-- attributed to anybody and stay NULL — which is exactly what the column being nullable is for, and they
-- were already unreachable before this migration for the same reason.
UPDATE "jobs" SET "user_id" = "nodes"."owner_user_id"
  FROM "nodes" WHERE "nodes"."id" = "jobs"."node_id" AND "jobs"."user_id" IS NULL;
