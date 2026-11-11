ALTER TABLE "automation_runs" DROP CONSTRAINT "automation_runs_status";--> statement-breakpoint
ALTER TABLE "automation_runs" ADD COLUMN "run_id" uuid;--> statement-breakpoint
CREATE INDEX "automation_runs_agent_run_idx" ON "automation_runs" USING btree ("run_id") WHERE "automation_runs"."run_id" is not null;--> statement-breakpoint
ALTER TABLE "automation_runs" ADD CONSTRAINT "automation_runs_status" CHECK ("automation_runs"."status" in ('running','succeeded','failed','cancelled','skipped'));