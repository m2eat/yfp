-- F1.2: work-item time triggers fire once per rule, work item and moment; reminders held for the morning digest; a new project's preset rules are marked so they do not count toward their owner's limit.
CREATE TABLE "automation_digest_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"automation_id" uuid NOT NULL,
	"issue_id" uuid NOT NULL,
	"source_key" text NOT NULL,
	"message" text NOT NULL,
	"digest_date" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "automation_digest_items_once" UNIQUE("automation_id","person_id","source_key"),
	CONSTRAINT "automation_digest_items_message" CHECK (char_length("automation_digest_items"."message") between 1 and 1000)
);
--> statement-breakpoint
CREATE TABLE "automation_due_firings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"automation_id" uuid NOT NULL,
	"issue_id" uuid NOT NULL,
	"fire_key" text NOT NULL,
	"fired_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "automation_due_firings_once" UNIQUE("automation_id","issue_id","fire_key")
);
--> statement-breakpoint
ALTER TABLE "automations" ADD COLUMN "preset" text;--> statement-breakpoint
ALTER TABLE "automation_digest_items" ADD CONSTRAINT "automation_digest_items_automation_id_automations_id_fk" FOREIGN KEY ("automation_id") REFERENCES "public"."automations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_digest_items" ADD CONSTRAINT "automation_digest_items_tenant_id_person_id_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","person_id") REFERENCES "public"."people"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_digest_items" ADD CONSTRAINT "automation_digest_items_tenant_id_issue_id_issues_tenant_id_id_fk" FOREIGN KEY ("tenant_id","issue_id") REFERENCES "public"."issues"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_due_firings" ADD CONSTRAINT "automation_due_firings_automation_id_automations_id_fk" FOREIGN KEY ("automation_id") REFERENCES "public"."automations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_due_firings" ADD CONSTRAINT "automation_due_firings_tenant_id_issue_id_issues_tenant_id_id_fk" FOREIGN KEY ("tenant_id","issue_id") REFERENCES "public"."issues"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "automation_digest_items_pending_idx" ON "automation_digest_items" USING btree ("tenant_id","person_id") WHERE "automation_digest_items"."digest_date" is null;--> statement-breakpoint
CREATE INDEX "automation_due_firings_recent_idx" ON "automation_due_firings" USING btree ("fired_at");