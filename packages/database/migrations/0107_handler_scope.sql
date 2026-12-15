ALTER TABLE "memberships" DROP CONSTRAINT "membership_duties";--> statement-breakpoint
ALTER TABLE "positions" DROP CONSTRAINT "position_default_duties";--> statement-breakpoint
UPDATE "memberships" SET "duties" = array_remove("duties", 'backup') WHERE 'backup' = any("duties");--> statement-breakpoint
UPDATE "positions" SET "default_duties" = array_remove("default_duties", 'backup') WHERE 'backup' = any("default_duties");--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "handler_scope" text DEFAULT 'open' NOT NULL;--> statement-breakpoint
-- Projects that exist today keep checking duties; new projects start open.
UPDATE "projects" SET "handler_scope" = 'duty';--> statement-breakpoint
ALTER TABLE "memberships" ADD CONSTRAINT "membership_duties" CHECK ("memberships"."duties" <@ array['executor','reviewer','tester','acceptor','releaser']::text[]);--> statement-breakpoint
ALTER TABLE "positions" ADD CONSTRAINT "position_default_duties" CHECK ("positions"."default_duties" <@ array['executor','reviewer','tester','acceptor','releaser']::text[]);--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "project_handler_scope" CHECK ("projects"."handler_scope" in ('open','duty'));
