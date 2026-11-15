CREATE TABLE "repositories" (
	"project_id" uuid PRIMARY KEY,
	"remote_url" text,
	"token" text,
	"token_hint" text,
	"token_set_at" timestamp with time zone,
	"fetched_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "repositories" ADD CONSTRAINT "repositories_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE;