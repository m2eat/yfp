-- D03.3 coordinated cutover: drain old Work API/worker writers before applying this migration.
-- Resume only the journal-aware deployment; do not approve a baseline while legacy writers can mutate silently.
-- No historical baseline/change rows are fabricated.

CREATE TABLE "baseline_items" (
	"tenant_id" uuid NOT NULL,
	"baseline_id" uuid NOT NULL,
	"issue_id" uuid NOT NULL,
	"snapshot" jsonb NOT NULL,
	CONSTRAINT "baseline_items_tenant_id_baseline_id_issue_id_pk" PRIMARY KEY("tenant_id","baseline_id","issue_id"),
	CONSTRAINT "baseline_item_snapshot" CHECK (jsonb_typeof("baseline_items"."snapshot") = 'object')
);
--> statement-breakpoint
CREATE TABLE "plan_baselines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"scope_key" text NOT NULL,
	"version" integer NOT NULL,
	"previous_baseline_id" uuid,
	"scope" jsonb NOT NULL,
	"projects" jsonb NOT NULL,
	"content_hash" text NOT NULL,
	"reason" text NOT NULL,
	"approved_by" uuid NOT NULL,
	"approved_at" timestamp with time zone NOT NULL,
	"item_count" integer NOT NULL,
	"source_watermark" bigint DEFAULT '0' NOT NULL,
	"module_epoch" integer NOT NULL,
	CONSTRAINT "plan_baselines_tenant_id_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "plan_baselines_tenant_id_scope_key_version_unique" UNIQUE("tenant_id","scope_key","version"),
	CONSTRAINT "plan_baseline_version" CHECK ("plan_baselines"."version" > 0),
	CONSTRAINT "plan_baseline_hash" CHECK ("plan_baselines"."content_hash" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "plan_baseline_reason" CHECK (length("plan_baselines"."reason") between 1 and 2000),
	CONSTRAINT "plan_baseline_item_count" CHECK ("plan_baselines"."item_count" >= 0),
	CONSTRAINT "plan_baseline_watermark" CHECK ("plan_baselines"."source_watermark" >= 0),
	CONSTRAINT "plan_baseline_module_epoch" CHECK ("plan_baselines"."module_epoch" > 0),
	CONSTRAINT "plan_baseline_scope" CHECK (jsonb_typeof("plan_baselines"."scope") = 'object'),
	CONSTRAINT "plan_baseline_projects" CHECK (jsonb_typeof("plan_baselines"."projects") = 'array')
);
--> statement-breakpoint
CREATE TABLE "plan_changes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"sequence" bigserial NOT NULL,
	"tenant_id" uuid NOT NULL,
	"issue_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"source_event_id" uuid NOT NULL,
	"action" text NOT NULL,
	"actor_id" uuid NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"snapshot" jsonb NOT NULL,
	CONSTRAINT "plan_changes_tenant_id_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "plan_changes_tenant_id_source_event_id_unique" UNIQUE("tenant_id","source_event_id"),
	CONSTRAINT "plan_change_action" CHECK (length("plan_changes"."action") between 1 and 200),
	CONSTRAINT "plan_change_snapshot" CHECK (jsonb_typeof("plan_changes"."snapshot") = 'object')
);
--> statement-breakpoint
ALTER TABLE "baseline_items" ADD CONSTRAINT "baseline_items_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "baseline_items" ADD CONSTRAINT "baseline_items_tenant_id_baseline_id_plan_baselines_tenant_id_id_fk" FOREIGN KEY ("tenant_id","baseline_id") REFERENCES "public"."plan_baselines"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "baseline_items" ADD CONSTRAINT "baseline_items_tenant_id_issue_id_issues_tenant_id_id_fk" FOREIGN KEY ("tenant_id","issue_id") REFERENCES "public"."issues"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_baselines" ADD CONSTRAINT "plan_baselines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_baselines" ADD CONSTRAINT "plan_baselines_tenant_id_previous_baseline_id_plan_baselines_tenant_id_id_fk" FOREIGN KEY ("tenant_id","previous_baseline_id") REFERENCES "public"."plan_baselines"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_baselines" ADD CONSTRAINT "plan_baselines_tenant_id_approved_by_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","approved_by") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_changes" ADD CONSTRAINT "plan_changes_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_changes" ADD CONSTRAINT "plan_changes_tenant_id_issue_id_issues_tenant_id_id_fk" FOREIGN KEY ("tenant_id","issue_id") REFERENCES "public"."issues"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_changes" ADD CONSTRAINT "plan_changes_tenant_id_project_id_projects_tenant_id_id_fk" FOREIGN KEY ("tenant_id","project_id") REFERENCES "public"."projects"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_changes" ADD CONSTRAINT "plan_changes_tenant_id_actor_id_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","actor_id") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "plan_changes_issue_sequence_idx" ON "plan_changes" USING btree ("tenant_id","issue_id","sequence");
--> statement-breakpoint
CREATE FUNCTION reject_plan_history_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Plan baseline history is immutable' USING ERRCODE = '23514';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER plan_baselines_immutable_update_guard BEFORE UPDATE ON plan_baselines
FOR EACH ROW EXECUTE FUNCTION reject_plan_history_update();
--> statement-breakpoint
CREATE TRIGGER baseline_items_immutable_update_guard BEFORE UPDATE ON baseline_items
FOR EACH ROW EXECUTE FUNCTION reject_plan_history_update();
--> statement-breakpoint
CREATE TRIGGER plan_changes_immutable_update_guard BEFORE UPDATE ON plan_changes
FOR EACH ROW EXECUTE FUNCTION reject_plan_history_update();