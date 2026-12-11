-- F0.8: termination reasons in the status history, freezing, watchers, nudges, and an index for an item's operation history.
CREATE TABLE "issue_nudges" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"issue_id" uuid NOT NULL,
	"sender_id" uuid NOT NULL,
	"recipient_id" uuid NOT NULL,
	"message" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "issue_nudge_message" CHECK (char_length("issue_nudges"."message") <= 200)
);
--> statement-breakpoint
CREATE TABLE "issue_watchers" (
	"tenant_id" uuid NOT NULL,
	"issue_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"watching" boolean NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "issue_watchers_tenant_id_issue_id_person_id_pk" PRIMARY KEY("tenant_id","issue_id","person_id")
);
--> statement-breakpoint
ALTER TABLE "issue_status_changes" ADD COLUMN "cancel_reason" text;--> statement-breakpoint
ALTER TABLE "issues" ADD COLUMN "frozen_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "issues" ADD COLUMN "frozen_by" uuid;--> statement-breakpoint
ALTER TABLE "issues" ADD COLUMN "frozen_reason" text;--> statement-breakpoint
ALTER TABLE "issue_nudges" ADD CONSTRAINT "issue_nudges_tenant_id_issue_id_issues_tenant_id_id_fk" FOREIGN KEY ("tenant_id","issue_id") REFERENCES "public"."issues"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_nudges" ADD CONSTRAINT "issue_nudges_tenant_id_sender_id_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","sender_id") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_nudges" ADD CONSTRAINT "issue_nudges_tenant_id_recipient_id_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","recipient_id") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_watchers" ADD CONSTRAINT "issue_watchers_tenant_id_issue_id_issues_tenant_id_id_fk" FOREIGN KEY ("tenant_id","issue_id") REFERENCES "public"."issues"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_watchers" ADD CONSTRAINT "issue_watchers_tenant_id_person_id_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","person_id") REFERENCES "public"."people"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "issue_nudges_sender_idx" ON "issue_nudges" USING btree ("tenant_id","issue_id","sender_id","created_at");--> statement-breakpoint
CREATE INDEX "issue_watchers_person_idx" ON "issue_watchers" USING btree ("tenant_id","person_id") WHERE "issue_watchers"."watching";--> statement-breakpoint
ALTER TABLE "issues" ADD CONSTRAINT "issues_frozen_by_fk" FOREIGN KEY ("tenant_id","frozen_by") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "command_activities_subject_idx" ON "command_activities" USING btree ("tenant_id",("subject"->>'type'),("subject"->>'id'));--> statement-breakpoint
ALTER TABLE "issue_status_changes" ADD CONSTRAINT "issue_status_change_cancel_reason" CHECK ("issue_status_changes"."cancel_reason" is null or ("issue_status_changes"."to_stage" = 'cancelled'
    and "issue_status_changes"."cancel_reason" in ('duplicate','wont_do','cannot_reproduce','superseded','other')));--> statement-breakpoint
ALTER TABLE "issues" ADD CONSTRAINT "issue_frozen" CHECK (("issues"."frozen_at" is null) = ("issues"."frozen_by" is null) and ("issues"."frozen_at" is null) = ("issues"."frozen_reason" is null)
    and ("issues"."frozen_reason" is null or char_length("issues"."frozen_reason") between 1 and 500));