ALTER TABLE "people" DROP CONSTRAINT "people_default_page";--> statement-breakpoint
ALTER TABLE "people" ALTER COLUMN "default_page" SET DEFAULT 'agent';--> statement-breakpoint
ALTER TABLE "people" ADD CONSTRAINT "people_default_page" CHECK ("people"."default_page" in ('agent', 'home', 'projects', 'tasks'));--> statement-breakpoint
-- ADR 0001: the Agent home becomes the landing page for everyone (demo data only).
UPDATE "people" SET "default_page" = 'agent' WHERE "default_page" = 'home';
