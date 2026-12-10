-- F0.7: deliverable slots a stage asks for before work leaves it. Only PR slots are offered; whether a work item meets one is computed from its code evidence, so nothing is stored per work item.
CREATE TABLE "project_deliverable_slots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"stage" text NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"required" boolean DEFAULT true NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"issue_kinds" text[],
	"position" integer NOT NULL,
	"archived" boolean DEFAULT false NOT NULL,
	"row_version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_deliverable_slots_tenant_id_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "project_deliverable_slot_stage" CHECK ("project_deliverable_slots"."stage" in ('backlog','planned','active','review')),
	CONSTRAINT "project_deliverable_slot_kind" CHECK ("project_deliverable_slots"."kind" in ('pull_request','link','attachment')),
	CONSTRAINT "project_deliverable_slot_name" CHECK (char_length("project_deliverable_slots"."name") between 1 and 30),
	CONSTRAINT "project_deliverable_slot_description" CHECK (char_length("project_deliverable_slots"."description") <= 200),
	CONSTRAINT "project_deliverable_slot_issue_kinds" CHECK ("project_deliverable_slots"."issue_kinds" is null or (cardinality("project_deliverable_slots"."issue_kinds") between 1 and 3 and "project_deliverable_slots"."issue_kinds" <@ array['feature','task','bug']::text[]))
);
--> statement-breakpoint
ALTER TABLE "project_deliverable_slots" ADD CONSTRAINT "project_deliverable_slots_tenant_id_project_id_projects_tenant_id_id_fk" FOREIGN KEY ("tenant_id","project_id") REFERENCES "public"."projects"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "project_deliverable_slots_project_idx" ON "project_deliverable_slots" USING btree ("tenant_id","project_id","stage","position");