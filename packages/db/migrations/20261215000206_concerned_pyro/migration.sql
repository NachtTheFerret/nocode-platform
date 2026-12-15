CREATE TABLE "hidden_stats" (
	"project_id" uuid,
	"workflow" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hidden_stats_pkey" PRIMARY KEY("project_id","workflow")
);
--> statement-breakpoint
ALTER TABLE "hidden_stats" ADD CONSTRAINT "hidden_stats_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE;