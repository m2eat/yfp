CREATE TABLE "code_pull_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"pull_request_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"actor_login" text,
	"actor_person_id" uuid,
	"sha" text,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"source" text NOT NULL,
	"dedupe_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "code_pull_events_dedupe" UNIQUE("tenant_id","pull_request_id","dedupe_key"),
	CONSTRAINT "code_pull_event_kind" CHECK ("code_pull_events"."kind" in ('opened','ready','pushed','review_submitted','checks_changed','merged','closed','reopened','retitled')),
	CONSTRAINT "code_pull_event_source" CHECK ("code_pull_events"."source" in ('webhook','refresh'))
);
--> statement-breakpoint
ALTER TABLE "code_pull_events" ADD CONSTRAINT "code_pull_events_pull_fk" FOREIGN KEY ("tenant_id","pull_request_id") REFERENCES "public"."code_pull_requests"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_pull_events" ADD CONSTRAINT "code_pull_events_actor_fk" FOREIGN KEY ("tenant_id","actor_person_id") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "code_pull_events_timeline_idx" ON "code_pull_events" USING btree ("tenant_id","pull_request_id","occurred_at");