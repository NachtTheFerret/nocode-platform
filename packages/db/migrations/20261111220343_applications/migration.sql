CREATE TABLE "applications" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"project_id" uuid NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"type" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "deployments" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"project_id" uuid NOT NULL,
	"environment_id" uuid NOT NULL,
	"application_id" uuid NOT NULL,
	"url" text NOT NULL,
	"admin_key" text,
	"key_set_at" timestamp with time zone,
	"plan" jsonb,
	"plan_read_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "flux_layouts" (
	"project_id" uuid PRIMARY KEY,
	"boxes" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "environments" ADD COLUMN "slug" text;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "slug" text;--> statement-breakpoint
CREATE UNIQUE INDEX "applications_project_id_slug_index" ON "applications" ("project_id","slug");--> statement-breakpoint
CREATE UNIQUE INDEX "applications_project_id_name_index" ON "applications" ("project_id","name");--> statement-breakpoint
CREATE UNIQUE INDEX "applications_project_id_id_index" ON "applications" ("project_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "deployments_environment_id_application_id_index" ON "deployments" ("environment_id","application_id");--> statement-breakpoint
CREATE UNIQUE INDEX "environments_project_id_slug_index" ON "environments" ("project_id","slug");--> statement-breakpoint
CREATE UNIQUE INDEX "environments_project_id_id_index" ON "environments" ("project_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "projects_slug_index" ON "projects" ("slug");--> statement-breakpoint
ALTER TABLE "applications" ADD CONSTRAINT "applications_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "deployments" ADD CONSTRAINT "deployments_environment_fkey" FOREIGN KEY ("project_id","environment_id") REFERENCES "environments"("project_id","id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "deployments" ADD CONSTRAINT "deployments_application_fkey" FOREIGN KEY ("project_id","application_id") REFERENCES "applications"("project_id","id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "flux_layouts" ADD CONSTRAINT "flux_layouts_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE;