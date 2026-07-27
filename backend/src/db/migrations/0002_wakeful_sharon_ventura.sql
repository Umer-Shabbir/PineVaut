-- Spaces: a member's named subdivision of their own allowance (DESIGN.md §3, ARCHITECTURE.md §4).
--
-- Hand-edited after `drizzle-kit generate`. The generated version added `nodes.space_id` as
-- NOT NULL in one statement, which fails the moment the table has a row in it. Every existing
-- member gets the one space they implicitly had all along ("Personal", uncapped — NULL allowance
-- is exactly the pre-spaces behaviour), their whole tree is moved into it, and only then does the
-- column become NOT NULL.

CREATE TABLE "spaces" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_user_id" text NOT NULL,
	"name" text NOT NULL,
	"allowance_bytes" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "spaces" ADD CONSTRAINT "spaces_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "spaces_owner_idx" ON "spaces" USING btree ("owner_user_id");--> statement-breakpoint

-- Backfill: one starter space per existing member.
INSERT INTO "spaces" ("owner_user_id", "name", "allowance_bytes")
SELECT "id", 'Personal', NULL FROM "users";--> statement-breakpoint

ALTER TABLE "nodes" ADD COLUMN "space_id" uuid;--> statement-breakpoint
UPDATE "nodes" SET "space_id" = "spaces"."id"
FROM "spaces" WHERE "spaces"."owner_user_id" = "nodes"."owner_user_id";--> statement-breakpoint
ALTER TABLE "nodes" ALTER COLUMN "space_id" SET NOT NULL;--> statement-breakpoint

DROP INDEX "nodes_owner_parent_idx";--> statement-breakpoint
ALTER TABLE "nodes" ADD CONSTRAINT "nodes_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "nodes_owner_space_parent_idx" ON "nodes" USING btree ("owner_user_id","space_id","parent_id");
