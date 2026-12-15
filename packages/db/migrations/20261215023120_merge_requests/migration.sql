CREATE TABLE "merge_requests" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"project_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"title" text NOT NULL,
	"source" text NOT NULL,
	"target" text NOT NULL,
	"state" text DEFAULT 'open' NOT NULL,
	"author_name" text NOT NULL,
	"author_email" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"merged_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"merged_by_name" text,
	"merged_by_email" text,
	"merge_commit" text,
	"merge_method" text,
	CONSTRAINT "merge_requests_state_check" CHECK ("state" in ('open', 'merged', 'closed'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "merge_requests_project_id_number_index" ON "merge_requests" ("project_id","number");--> statement-breakpoint
CREATE UNIQUE INDEX "merge_requests_open_pair_index" ON "merge_requests" ("project_id","source","target") WHERE "state" = 'open';--> statement-breakpoint
ALTER TABLE "merge_requests" ADD CONSTRAINT "merge_requests_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE;