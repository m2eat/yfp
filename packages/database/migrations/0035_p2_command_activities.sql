CREATE TABLE "command_activities" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"command" text NOT NULL,
	"via" text NOT NULL,
	"run_id" uuid,
	"subject" jsonb NOT NULL,
	"summary" text NOT NULL,
	"undo" jsonb,
	"undone_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "command_activity_via" CHECK (("command_activities"."via" = 'ui' and "command_activities"."run_id" is null) or ("command_activities"."via" = 'agent' and "command_activities"."run_id" is not null)),
	CONSTRAINT "command_activity_undo" CHECK ("command_activities"."undone_at" is null or "command_activities"."undo" is not null)
);
--> statement-breakpoint
ALTER TABLE "command_activities" ADD CONSTRAINT "command_activities_tenant_id_actor_id_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","actor_id") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "command_activities_actor_idx" ON "command_activities" USING btree ("tenant_id","actor_id","created_at");