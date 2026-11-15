ALTER TABLE "environments" ADD COLUMN "read_by_browser" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "environments_read_by_browser_index" ON "environments" ("project_id") WHERE "read_by_browser";--> statement-breakpoint
ALTER TABLE "environments" ADD CONSTRAINT "environments_deployed_or_read_check" CHECK (not ("deployed_by_tool" and "read_by_browser"));