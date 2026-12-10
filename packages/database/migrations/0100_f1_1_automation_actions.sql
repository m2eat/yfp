-- F1.1: an automation runs a list of one to five actions in order; each existing rule keeps its one action as a one-item list.
ALTER TABLE "automations" ADD COLUMN "actions" jsonb;--> statement-breakpoint
UPDATE "automations" SET "actions" = jsonb_build_array("action");--> statement-breakpoint
ALTER TABLE "automations" ALTER COLUMN "actions" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "automations" DROP COLUMN "action";--> statement-breakpoint
ALTER TABLE "automations" ADD CONSTRAINT "automations_actions" CHECK (jsonb_typeof("automations"."actions") = 'array' and jsonb_array_length("automations"."actions") between 1 and 5);--> statement-breakpoint
-- Commands an automation runs are recorded as its owner's, by way of `automation`, with no Agent run.
ALTER TABLE "command_activities" DROP CONSTRAINT "command_activity_via";--> statement-breakpoint
ALTER TABLE "command_activities" ADD CONSTRAINT "command_activity_via" CHECK (("command_activities"."via" in ('ui','automation') and "command_activities"."run_id" is null) or ("command_activities"."via" = 'agent' and "command_activities"."run_id" is not null));
