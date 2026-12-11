CREATE TABLE "command_change_set_undos" (
	"tenant_id" uuid NOT NULL,
	"change_set_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"status" text DEFAULT 'undoing' NOT NULL,
	"result" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "command_change_set_undos_tenant_id_change_set_id_pk" PRIMARY KEY("tenant_id","change_set_id"),
	CONSTRAINT "command_change_set_undo_status" CHECK ("command_change_set_undos"."status" in ('undoing','finished')),
	CONSTRAINT "command_change_set_undo_result" CHECK (("command_change_set_undos"."status" = 'finished') = ("command_change_set_undos"."result" is not null and "command_change_set_undos"."finished_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "command_activities" ADD COLUMN "change_set_id" uuid;--> statement-breakpoint
ALTER TABLE "command_activities" ADD COLUMN "batch_activity_id" uuid;--> statement-breakpoint
ALTER TABLE "command_activities" ADD COLUMN "changes" jsonb;--> statement-breakpoint
-- Existing Agent activities join their run's change set; each existing MCP activity is a change set of its own.
UPDATE "command_activities" SET "change_set_id" = "run_id" WHERE "via" = 'agent';--> statement-breakpoint
UPDATE "command_activities" SET "change_set_id" = "id" WHERE "via" = 'mcp';--> statement-breakpoint
CREATE INDEX "command_activities_change_set_idx" ON "command_activities" USING btree ("tenant_id","change_set_id");--> statement-breakpoint
ALTER TABLE "command_activities" ADD CONSTRAINT "command_activity_change_set" CHECK ("command_activities"."change_set_id" is null or "command_activities"."via" in ('agent','mcp') or "command_activities"."batch_activity_id" is not null);