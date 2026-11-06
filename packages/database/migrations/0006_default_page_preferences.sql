ALTER TABLE "people" DROP CONSTRAINT "people_default_page";--> statement-breakpoint
UPDATE "people" SET "default_page" = 'resume' WHERE "default_page" = 'workbench';--> statement-breakpoint
ALTER TABLE "people" ALTER COLUMN "default_page" SET DEFAULT 'resume';--> statement-breakpoint
ALTER TABLE "people" ADD CONSTRAINT "people_default_page" CHECK ("people"."default_page" in ('resume', 'projects', 'tasks'));