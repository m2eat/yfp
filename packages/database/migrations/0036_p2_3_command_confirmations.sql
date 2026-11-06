ALTER TABLE "command_activities" ADD COLUMN "status" text DEFAULT 'executed' NOT NULL;--> statement-breakpoint
ALTER TABLE "command_activities" ADD COLUMN "input" jsonb;--> statement-breakpoint
ALTER TABLE "command_activities" ADD COLUMN "expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "command_activities" ADD COLUMN "decided_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "command_activities" ADD CONSTRAINT "command_activity_status" CHECK ("command_activities"."status" in ('executed','pending','confirming','rejected','expired'));--> statement-breakpoint
ALTER TABLE "command_activities" ADD CONSTRAINT "command_activity_pending" CHECK ("command_activities"."status" not in ('pending','confirming') or ("command_activities"."input" is not null and "command_activities"."expires_at" is not null));