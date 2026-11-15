ALTER TABLE "environments" ADD COLUMN "branch" text;--> statement-breakpoint
ALTER TABLE "environments" ADD COLUMN "protected" boolean DEFAULT false NOT NULL;