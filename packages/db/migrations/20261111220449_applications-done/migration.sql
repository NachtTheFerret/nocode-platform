ALTER TABLE "environments" DROP COLUMN "url";--> statement-breakpoint
ALTER TABLE "environments" DROP COLUMN "admin_key";--> statement-breakpoint
ALTER TABLE "environments" ALTER COLUMN "slug" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" ALTER COLUMN "slug" SET NOT NULL;