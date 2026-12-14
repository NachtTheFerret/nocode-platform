ALTER TABLE "environments" ADD COLUMN "admin_key" text;--> statement-breakpoint
ALTER TABLE "environments" ADD COLUMN "key_set_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "environments" ADD COLUMN "key_urls" text[] DEFAULT '{}'::text[] NOT NULL;