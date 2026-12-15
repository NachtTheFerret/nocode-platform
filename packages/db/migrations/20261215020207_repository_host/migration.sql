ALTER TABLE "repositories" ADD COLUMN "host" text;--> statement-breakpoint
ALTER TABLE "repositories" ADD COLUMN "host_chosen" boolean DEFAULT false NOT NULL;