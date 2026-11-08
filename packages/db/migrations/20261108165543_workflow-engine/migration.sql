CREATE SCHEMA "wf";
--> statement-breakpoint
CREATE TABLE "wf"."event_occurrences" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"event_id" uuid NOT NULL,
	"payload" jsonb NOT NULL,
	"source_run_id" uuid,
	"source_step_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"dispatched_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "wf"."events" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"name" text NOT NULL UNIQUE,
	"source" text NOT NULL,
	"payload_schema" jsonb NOT NULL,
	"description" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wf"."runs" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"workflow_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"status" text NOT NULL,
	"input" jsonb NOT NULL,
	"output" jsonb,
	"error" jsonb,
	"trigger_occurrence_id" uuid,
	"idempotency_key" text UNIQUE,
	"lease_owner" text,
	"lease_until" timestamp with time zone,
	"wake_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "wf"."steps" (
	"run_id" uuid,
	"step_key" text,
	"kind" text NOT NULL,
	"status" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"input" jsonb,
	"output" jsonb,
	"error" jsonb,
	"wake_at" timestamp with time zone,
	"event_id" uuid,
	"match" jsonb,
	"matched_occurrence_id" uuid,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	CONSTRAINT "steps_pkey" PRIMARY KEY("run_id","step_key")
);
--> statement-breakpoint
CREATE TABLE "wf"."workflow_versions" (
	"workflow_id" uuid,
	"version" integer,
	"definition" jsonb NOT NULL,
	"hash" text NOT NULL,
	"trigger_type" text NOT NULL,
	"trigger_event_id" uuid,
	"status" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workflow_versions_pkey" PRIMARY KEY("workflow_id","version")
);
--> statement-breakpoint
CREATE TABLE "wf"."workflows" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"slug" text NOT NULL UNIQUE,
	"name" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"current_version" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "event_occurrences_created_at_index" ON "wf"."event_occurrences" ("created_at") WHERE "dispatched_at" is null;--> statement-breakpoint
CREATE INDEX "event_occurrences_event_id_created_at_index" ON "wf"."event_occurrences" ("event_id","created_at");--> statement-breakpoint
CREATE INDEX "event_occurrences_payload_index" ON "wf"."event_occurrences" USING gin ("payload");--> statement-breakpoint
CREATE INDEX "runs_wake_at_index" ON "wf"."runs" ("wake_at") WHERE "status" in ('pending', 'sleeping', 'waiting');--> statement-breakpoint
CREATE INDEX "runs_lease_until_index" ON "wf"."runs" ("lease_until") WHERE "status" = 'running';--> statement-breakpoint
CREATE INDEX "runs_workflow_id_created_at_index" ON "wf"."runs" ("workflow_id","created_at" DESC);--> statement-breakpoint
CREATE UNIQUE INDEX "steps_run_id_matched_occurrence_id_index" ON "wf"."steps" ("run_id","matched_occurrence_id") WHERE "matched_occurrence_id" is not null;--> statement-breakpoint
CREATE INDEX "steps_event_id_index" ON "wf"."steps" ("event_id") WHERE "kind" = 'wait' and "status" = 'pending';--> statement-breakpoint
CREATE INDEX "workflow_versions_trigger_event_id_index" ON "wf"."workflow_versions" ("trigger_event_id") WHERE "status" = 'active';--> statement-breakpoint
ALTER TABLE "wf"."event_occurrences" ADD CONSTRAINT "event_occurrences_event_id_events_id_fkey" FOREIGN KEY ("event_id") REFERENCES "wf"."events"("id");--> statement-breakpoint
ALTER TABLE "wf"."event_occurrences" ADD CONSTRAINT "event_occurrences_source_run_id_runs_id_fkey" FOREIGN KEY ("source_run_id") REFERENCES "wf"."runs"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "wf"."runs" ADD CONSTRAINT "runs_workflow_id_workflows_id_fkey" FOREIGN KEY ("workflow_id") REFERENCES "wf"."workflows"("id");--> statement-breakpoint
ALTER TABLE "wf"."runs" ADD CONSTRAINT "runs_trigger_occurrence_id_event_occurrences_id_fkey" FOREIGN KEY ("trigger_occurrence_id") REFERENCES "wf"."event_occurrences"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "wf"."runs" ADD CONSTRAINT "runs_workflow_version_fkey" FOREIGN KEY ("workflow_id","version") REFERENCES "wf"."workflow_versions"("workflow_id","version");--> statement-breakpoint
ALTER TABLE "wf"."steps" ADD CONSTRAINT "steps_run_id_runs_id_fkey" FOREIGN KEY ("run_id") REFERENCES "wf"."runs"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "wf"."steps" ADD CONSTRAINT "steps_event_id_events_id_fkey" FOREIGN KEY ("event_id") REFERENCES "wf"."events"("id");--> statement-breakpoint
ALTER TABLE "wf"."steps" ADD CONSTRAINT "steps_matched_occurrence_id_event_occurrences_id_fkey" FOREIGN KEY ("matched_occurrence_id") REFERENCES "wf"."event_occurrences"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "wf"."workflow_versions" ADD CONSTRAINT "workflow_versions_workflow_id_workflows_id_fkey" FOREIGN KEY ("workflow_id") REFERENCES "wf"."workflows"("id");--> statement-breakpoint
ALTER TABLE "wf"."workflow_versions" ADD CONSTRAINT "workflow_versions_trigger_event_id_events_id_fkey" FOREIGN KEY ("trigger_event_id") REFERENCES "wf"."events"("id");