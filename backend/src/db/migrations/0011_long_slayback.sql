CREATE TABLE "admin_audit_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"actor_user_id" text,
	"actor_name" text,
	"action" text NOT NULL,
	"subject" text,
	"detail" text,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "redundancy_samples" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"sampled_at" timestamp with time zone DEFAULT now() NOT NULL,
	"files" integer NOT NULL,
	"copies" integer NOT NULL,
	"under_replicated_files" integer NOT NULL,
	"unrecoverable_files" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "storage_samples" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"sampled_at" timestamp with time zone DEFAULT now() NOT NULL,
	"google_account_id" uuid NOT NULL,
	"total_bytes" bigint NOT NULL,
	"used_bytes" bigint NOT NULL,
	"stored_bytes" bigint NOT NULL,
	"copies" integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE "chunk_locations" ADD COLUMN "placed_ms" integer;--> statement-breakpoint
ALTER TABLE "google_accounts" ADD COLUMN "paused_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "google_accounts" ADD COLUMN "reserve_bytes" bigint;--> statement-breakpoint
ALTER TABLE "google_accounts" ADD COLUMN "grant_started_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
-- Hand-added to the generated migration (as 0002 and 0010 also are, and for the same kind of reason).
-- The DEFAULT above would date every existing Drive's grant to the moment this migration ran, which is the
-- one value that is certainly wrong: a Drive linked three weeks ago would read as granted today, and the
-- consent-screen heuristic (ARCHITECTURE.md §9) measures exactly the gap between a grant starting and
-- lapsing. `linked_at` is true for any Drive that has never been renewed, and a renewal rewrites this
-- column itself, so this is the closest thing to correct that the data supports.
UPDATE "google_accounts" SET "grant_started_at" = "linked_at";--> statement-breakpoint
ALTER TABLE "google_accounts" ADD COLUMN "grant_lapsed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "subject" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "suspended_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "read_only_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "max_upload_bytes" bigint;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "soft_quota_bytes" bigint;--> statement-breakpoint
ALTER TABLE "admin_audit_log" ADD CONSTRAINT "admin_audit_log_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storage_samples" ADD CONSTRAINT "storage_samples_google_account_id_google_accounts_id_fk" FOREIGN KEY ("google_account_id") REFERENCES "public"."google_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "admin_audit_log_occurred_idx" ON "admin_audit_log" USING btree ("occurred_at");--> statement-breakpoint
CREATE INDEX "redundancy_samples_sampled_idx" ON "redundancy_samples" USING btree ("sampled_at");--> statement-breakpoint
CREATE INDEX "storage_samples_account_idx" ON "storage_samples" USING btree ("google_account_id","sampled_at");