ALTER TABLE "people" DROP CONSTRAINT "people_default_page";--> statement-breakpoint
UPDATE "people" SET "default_page" = 'home' WHERE "default_page" = 'resume';--> statement-breakpoint
ALTER TABLE "people" ALTER COLUMN "default_page" SET DEFAULT 'home';--> statement-breakpoint
ALTER TABLE "people" ADD CONSTRAINT "people_default_page" CHECK ("people"."default_page" in ('home', 'projects', 'tasks'));