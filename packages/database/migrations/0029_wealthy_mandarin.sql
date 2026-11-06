CREATE TABLE "deployment_artifact_tombstones" (
	"module_id" text PRIMARY KEY NOT NULL,
	"source" text NOT NULL,
	"publisher" text NOT NULL,
	"removed_manifest_hash" text NOT NULL,
	"retired_release_id" uuid NOT NULL,
	"retired_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "deployment_tombstone_module" CHECK ("deployment_artifact_tombstones"."module_id" ~ '^[a-z][a-z0-9-]*$'),
	CONSTRAINT "deployment_tombstone_source" CHECK ("deployment_artifact_tombstones"."publisher" = 'yfp' and "deployment_artifact_tombstones"."source" = 'builtin:yfp'),
	CONSTRAINT "deployment_tombstone_manifest" CHECK ("deployment_artifact_tombstones"."removed_manifest_hash" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
CREATE TABLE "deployment_controls" (
	"id" text PRIMARY KEY DEFAULT 'global' NOT NULL,
	"mode" text DEFAULT 'enrollment' NOT NULL,
	"generation" integer DEFAULT 0 NOT NULL,
	"active_release_id" uuid,
	"pending_release_id" uuid,
	"active_manifest_hash" text,
	"current_schema_version" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "deployment_control_singleton" CHECK ("deployment_controls"."id" = 'global'),
	CONSTRAINT "deployment_control_generation" CHECK ("deployment_controls"."generation" >= 0),
	CONSTRAINT "deployment_control_mode" CHECK ("deployment_controls"."mode" in ('enrollment','active','maintenance')),
	CONSTRAINT "deployment_control_active" CHECK (("deployment_controls"."mode" = 'enrollment' and "deployment_controls"."active_release_id" is null and "deployment_controls"."pending_release_id" is null and "deployment_controls"."active_manifest_hash" is null) or ("deployment_controls"."mode" = 'active' and "deployment_controls"."active_release_id" is not null and "deployment_controls"."active_manifest_hash" is not null and "deployment_controls"."pending_release_id" is null) or ("deployment_controls"."mode" = 'maintenance' and "deployment_controls"."pending_release_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "deployment_instances" (
	"id" uuid PRIMARY KEY NOT NULL,
	"role" text NOT NULL,
	"manifest_hash" text NOT NULL,
	"release_id" uuid,
	"generation" integer NOT NULL,
	"fence" integer DEFAULT 1 NOT NULL,
	"supported_contracts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"heartbeat_at" timestamp with time zone DEFAULT now() NOT NULL,
	"heartbeat_until" timestamp with time zone NOT NULL,
	"ready_at" timestamp with time zone,
	"stopped_at" timestamp with time zone,
	CONSTRAINT "deployment_instance_role" CHECK ("deployment_instances"."role" in ('client','worker')),
	CONSTRAINT "deployment_instance_generation" CHECK ("deployment_instances"."generation" >= 0 and "deployment_instances"."fence" > 0),
	CONSTRAINT "deployment_instance_manifest" CHECK ("deployment_instances"."manifest_hash" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "deployment_instance_contracts" CHECK (jsonb_typeof("deployment_instances"."supported_contracts") = 'array')
);
--> statement-breakpoint
CREATE TABLE "deployment_manifests" (
	"hash" text PRIMARY KEY NOT NULL,
	"preset" text NOT NULL,
	"publisher" text NOT NULL,
	"source" text NOT NULL,
	"modules" jsonb NOT NULL,
	"reviewed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "deployment_manifest_hash" CHECK ("deployment_manifests"."hash" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "deployment_manifest_preset" CHECK ("deployment_manifests"."preset" in ('standard','core','reports','without-work','without-business','custom')),
	CONSTRAINT "deployment_manifest_source" CHECK ("deployment_manifests"."publisher" = 'yfp' and "deployment_manifests"."source" = 'builtin:yfp'),
	CONSTRAINT "deployment_manifest_modules" CHECK (jsonb_typeof("deployment_manifests"."modules") = 'array' and jsonb_array_length("deployment_manifests"."modules") > 0)
);
--> statement-breakpoint
CREATE TABLE "deployment_release_steps" (
	"release_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempt" integer DEFAULT 0 NOT NULL,
	"execution_token" uuid,
	"lease_until" timestamp with time zone,
	"failure_code" text,
	"blockers" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	CONSTRAINT "deployment_release_steps_release_id_kind_pk" PRIMARY KEY("release_id","kind"),
	CONSTRAINT "deployment_release_step_kind" CHECK ("deployment_release_steps"."kind" in ('expand','migrate','activate','contract')),
	CONSTRAINT "deployment_release_step_status" CHECK ("deployment_release_steps"."status" in ('pending','running','completed','failed','blocked')),
	CONSTRAINT "deployment_release_step_attempt" CHECK ("deployment_release_steps"."attempt" >= 0),
	CONSTRAINT "deployment_release_step_lease" CHECK (("deployment_release_steps"."status" = 'running' and "deployment_release_steps"."execution_token" is not null and "deployment_release_steps"."lease_until" is not null and "deployment_release_steps"."completed_at" is null) or ("deployment_release_steps"."status" <> 'running' and "deployment_release_steps"."execution_token" is null and "deployment_release_steps"."lease_until" is null))
);
--> statement-breakpoint
CREATE TABLE "deployment_releases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"request_id" uuid NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"strategy" text DEFAULT 'maintenance' NOT NULL,
	"target_manifest_hash" text NOT NULL,
	"previous_manifest_hash" text,
	"removed_module_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"generation" integer,
	"operator_tenant_id" uuid NOT NULL,
	"operator_person_id" uuid NOT NULL,
	"summary" text NOT NULL,
	"reviewed_at" timestamp with time zone,
	"activated_at" timestamp with time zone,
	"failure_code" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "deployment_releases_request_id_unique" UNIQUE("request_id"),
	CONSTRAINT "deployment_release_status" CHECK ("deployment_releases"."status" in ('draft','reviewed','executing','active','failed','retired')),
	CONSTRAINT "deployment_release_strategy" CHECK ("deployment_releases"."strategy" = 'maintenance'),
	CONSTRAINT "deployment_release_generation" CHECK ("deployment_releases"."generation" is null or "deployment_releases"."generation" > 0),
	CONSTRAINT "deployment_release_summary" CHECK (length("deployment_releases"."summary") between 1 and 500),
	CONSTRAINT "deployment_release_ids" CHECK ("deployment_releases"."operator_tenant_id" is not null and "deployment_releases"."operator_person_id" is not null)
);
--> statement-breakpoint
CREATE TABLE "tenant_history_policies" (
	"tenant_id" uuid NOT NULL,
	"owner" text NOT NULL,
	"disposition" text DEFAULT 'retain' NOT NULL,
	"policy_version" integer DEFAULT 1 NOT NULL,
	"sealed_at" timestamp with time zone,
	"last_review_id" uuid,
	"updated_by" uuid NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tenant_history_policies_tenant_id_owner_pk" PRIMARY KEY("tenant_id","owner"),
	CONSTRAINT "tenant_history_policy_owner" CHECK ("tenant_history_policies"."owner" in ('work','reports')),
	CONSTRAINT "tenant_history_policy_disposition" CHECK ("tenant_history_policies"."disposition" in ('retain','sealed')),
	CONSTRAINT "tenant_history_policy_version" CHECK ("tenant_history_policies"."policy_version" > 0),
	CONSTRAINT "tenant_history_policy_sealed" CHECK (("tenant_history_policies"."disposition" = 'sealed' and "tenant_history_policies"."sealed_at" is not null) or ("tenant_history_policies"."disposition" = 'retain' and "tenant_history_policies"."sealed_at" is null))
);
--> statement-breakpoint
CREATE TABLE "tenant_purge_plans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"owner" text NOT NULL,
	"object_type" text NOT NULL,
	"object_ids" uuid[] NOT NULL,
	"status" text DEFAULT 'planned' NOT NULL,
	"plan_hash" text NOT NULL,
	"requester_id" uuid NOT NULL,
	"approver_id" uuid,
	"executor_id" uuid,
	"policy_version" integer NOT NULL,
	"graph_version" integer NOT NULL,
	"authorization_version" integer NOT NULL,
	"row_version" integer DEFAULT 1 NOT NULL,
	"row_counts" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"object_versions" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"blockers" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"disclosures" jsonb NOT NULL,
	"failure_code" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"approved_at" timestamp with time zone,
	"executed_at" timestamp with time zone,
	CONSTRAINT "tenant_purge_plan_request_unique" UNIQUE("tenant_id","request_id"),
	CONSTRAINT "tenant_purge_plan_owner" CHECK (("tenant_purge_plans"."owner" = 'work' and "tenant_purge_plans"."object_type" = 'issue') or ("tenant_purge_plans"."owner" = 'reports' and "tenant_purge_plans"."object_type" = 'report')),
	CONSTRAINT "tenant_purge_plan_status" CHECK ("tenant_purge_plans"."status" in ('planned','approved','executing','executed','blocked','cancelled','failed')),
	CONSTRAINT "tenant_purge_plan_hash" CHECK ("tenant_purge_plans"."plan_hash" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "tenant_purge_plan_scope" CHECK (cardinality("tenant_purge_plans"."object_ids") between 1 and 100),
	CONSTRAINT "tenant_purge_plan_versions" CHECK ("tenant_purge_plans"."policy_version" > 0 and "tenant_purge_plans"."graph_version" >= 0 and "tenant_purge_plans"."authorization_version" > 0 and "tenant_purge_plans"."row_version" > 0),
	CONSTRAINT "tenant_purge_plan_metadata" CHECK (jsonb_typeof("tenant_purge_plans"."row_counts") = 'object' and jsonb_typeof("tenant_purge_plans"."object_versions") = 'object' and jsonb_typeof("tenant_purge_plans"."blockers") = 'array' and jsonb_typeof("tenant_purge_plans"."disclosures") = 'object'),
	CONSTRAINT "tenant_purge_plan_approval" CHECK (("tenant_purge_plans"."status" = 'planned' and "tenant_purge_plans"."approver_id" is null and "tenant_purge_plans"."executor_id" is null and "tenant_purge_plans"."approved_at" is null and "tenant_purge_plans"."executed_at" is null and "tenant_purge_plans"."failure_code" is null) or ("tenant_purge_plans"."status" = 'approved' and "tenant_purge_plans"."approver_id" is not null and "tenant_purge_plans"."approved_at" is not null and "tenant_purge_plans"."executor_id" is null and "tenant_purge_plans"."executed_at" is null and "tenant_purge_plans"."failure_code" is null) or ("tenant_purge_plans"."status" = 'executing' and "tenant_purge_plans"."approver_id" is not null and "tenant_purge_plans"."approved_at" is not null and "tenant_purge_plans"."executor_id" is not null and "tenant_purge_plans"."executed_at" is null and "tenant_purge_plans"."failure_code" is null) or ("tenant_purge_plans"."status" = 'executed' and "tenant_purge_plans"."approver_id" is not null and "tenant_purge_plans"."approved_at" is not null and "tenant_purge_plans"."executor_id" is not null and "tenant_purge_plans"."executed_at" is not null and "tenant_purge_plans"."failure_code" is null) or ("tenant_purge_plans"."status" = 'blocked' and "tenant_purge_plans"."approver_id" is not null and "tenant_purge_plans"."approved_at" is not null and "tenant_purge_plans"."executor_id" is null and "tenant_purge_plans"."executed_at" is null and "tenant_purge_plans"."failure_code" is not null) or ("tenant_purge_plans"."status" in ('cancelled','failed') and "tenant_purge_plans"."executed_at" is null and "tenant_purge_plans"."failure_code" is not null))
);
--> statement-breakpoint
CREATE TABLE "tenant_purge_receipts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"owner" text NOT NULL,
	"object_type" text NOT NULL,
	"object_ids" uuid[] NOT NULL,
	"row_counts" jsonb NOT NULL,
	"plan_hash" text NOT NULL,
	"executed_by" uuid NOT NULL,
	"executed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tenant_purge_receipt_plan_unique" UNIQUE("plan_id"),
	CONSTRAINT "tenant_purge_receipt_owner" CHECK (("tenant_purge_receipts"."owner" = 'work' and "tenant_purge_receipts"."object_type" = 'issue') or ("tenant_purge_receipts"."owner" = 'reports' and "tenant_purge_receipts"."object_type" = 'report')),
	CONSTRAINT "tenant_purge_receipt_scope" CHECK (cardinality("tenant_purge_receipts"."object_ids") between 1 and 100),
	CONSTRAINT "tenant_purge_receipt_hash" CHECK ("tenant_purge_receipts"."plan_hash" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "tenant_purge_receipt_counts" CHECK (jsonb_typeof("tenant_purge_receipts"."row_counts") = 'object')
);
--> statement-breakpoint
CREATE TABLE "tenant_retention_reviews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"owner" text NOT NULL,
	"operation" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"request_hash" text NOT NULL,
	"reason" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"requester_id" uuid NOT NULL,
	"approver_id" uuid,
	"policy_version" integer NOT NULL,
	"graph_version" integer NOT NULL,
	"authorization_version" integer NOT NULL,
	"row_version" integer DEFAULT 1 NOT NULL,
	"blockers" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"failure_code" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"approved_at" timestamp with time zone,
	"executed_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	CONSTRAINT "tenant_retention_review_request_unique" UNIQUE("tenant_id","request_id"),
	CONSTRAINT "tenant_retention_review_reason" CHECK (length("tenant_retention_reviews"."reason") between 1 and 2000),
	CONSTRAINT "tenant_retention_review_owner" CHECK ("tenant_retention_reviews"."owner" in ('work','reports')),
	CONSTRAINT "tenant_retention_review_operation" CHECK ("tenant_retention_reviews"."operation" in ('seal_history','retire_owner','cancel_inexecutable','retire_external')),
	CONSTRAINT "tenant_retention_review_status" CHECK ("tenant_retention_reviews"."status" in ('pending','approved','executed','blocked','cancelled')),
	CONSTRAINT "tenant_retention_review_hash" CHECK ("tenant_retention_reviews"."request_hash" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "tenant_retention_review_versions" CHECK ("tenant_retention_reviews"."policy_version" > 0 and "tenant_retention_reviews"."graph_version" >= 0 and "tenant_retention_reviews"."authorization_version" > 0 and "tenant_retention_reviews"."row_version" > 0),
	CONSTRAINT "tenant_retention_review_payload" CHECK (jsonb_typeof("tenant_retention_reviews"."payload") = 'object' and jsonb_typeof("tenant_retention_reviews"."blockers") = 'array'),
	CONSTRAINT "tenant_retention_review_failure" CHECK (("tenant_retention_reviews"."status" = 'blocked' and "tenant_retention_reviews"."failure_code" is not null) or ("tenant_retention_reviews"."status" <> 'blocked' and "tenant_retention_reviews"."failure_code" is null)),
	CONSTRAINT "tenant_retention_review_approval" CHECK (("tenant_retention_reviews"."status" = 'pending' and "tenant_retention_reviews"."approver_id" is null and "tenant_retention_reviews"."approved_at" is null and "tenant_retention_reviews"."executed_at" is null and "tenant_retention_reviews"."cancelled_at" is null) or ("tenant_retention_reviews"."status" = 'approved' and "tenant_retention_reviews"."approver_id" is not null and "tenant_retention_reviews"."approved_at" is not null and "tenant_retention_reviews"."executed_at" is null and "tenant_retention_reviews"."cancelled_at" is null) or ("tenant_retention_reviews"."status" = 'executed' and "tenant_retention_reviews"."approver_id" is not null and "tenant_retention_reviews"."approved_at" is not null and "tenant_retention_reviews"."executed_at" is not null and "tenant_retention_reviews"."cancelled_at" is null) or ("tenant_retention_reviews"."status" = 'blocked' and "tenant_retention_reviews"."approver_id" is not null and "tenant_retention_reviews"."approved_at" is not null and "tenant_retention_reviews"."executed_at" is null and "tenant_retention_reviews"."cancelled_at" is null) or ("tenant_retention_reviews"."status" = 'cancelled' and "tenant_retention_reviews"."cancelled_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "tenant_retirement_tombstones" (
	"tenant_id" uuid NOT NULL,
	"owner" text NOT NULL,
	"history_disposition" text NOT NULL,
	"retirement_review_id" uuid NOT NULL,
	"retired_by" uuid NOT NULL,
	"external_disposition" text DEFAULT 'retained' NOT NULL,
	"retired_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tenant_retirement_tombstones_tenant_id_owner_pk" PRIMARY KEY("tenant_id","owner"),
	CONSTRAINT "tenant_retirement_tombstone_owner" CHECK ("tenant_retirement_tombstones"."owner" in ('work','reports')),
	CONSTRAINT "tenant_retirement_tombstone_history" CHECK ("tenant_retirement_tombstones"."history_disposition" = 'sealed'),
	CONSTRAINT "tenant_retirement_tombstone_external" CHECK ("tenant_retirement_tombstones"."external_disposition" in ('retained','verified_settled'))
);
--> statement-breakpoint
ALTER TABLE "deployment_artifact_tombstones" ADD CONSTRAINT "deployment_artifact_tombstones_retired_release_id_deployment_releases_id_fk" FOREIGN KEY ("retired_release_id") REFERENCES "public"."deployment_releases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deployment_instances" ADD CONSTRAINT "deployment_instances_manifest_hash_deployment_manifests_hash_fk" FOREIGN KEY ("manifest_hash") REFERENCES "public"."deployment_manifests"("hash") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deployment_instances" ADD CONSTRAINT "deployment_instances_release_id_deployment_releases_id_fk" FOREIGN KEY ("release_id") REFERENCES "public"."deployment_releases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deployment_release_steps" ADD CONSTRAINT "deployment_release_steps_release_id_deployment_releases_id_fk" FOREIGN KEY ("release_id") REFERENCES "public"."deployment_releases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deployment_releases" ADD CONSTRAINT "deployment_releases_target_manifest_hash_deployment_manifests_hash_fk" FOREIGN KEY ("target_manifest_hash") REFERENCES "public"."deployment_manifests"("hash") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_history_policies" ADD CONSTRAINT "tenant_history_policies_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_history_policies" ADD CONSTRAINT "tenant_history_policies_tenant_id_updated_by_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","updated_by") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_purge_plans" ADD CONSTRAINT "tenant_purge_plans_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_purge_plans" ADD CONSTRAINT "tenant_purge_plans_tenant_id_requester_id_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","requester_id") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_purge_plans" ADD CONSTRAINT "tenant_purge_plans_tenant_id_approver_id_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","approver_id") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_purge_plans" ADD CONSTRAINT "tenant_purge_plans_tenant_id_executor_id_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","executor_id") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_purge_receipts" ADD CONSTRAINT "tenant_purge_receipts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_purge_receipts" ADD CONSTRAINT "tenant_purge_receipts_plan_id_tenant_purge_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."tenant_purge_plans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_purge_receipts" ADD CONSTRAINT "tenant_purge_receipts_tenant_id_executed_by_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","executed_by") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_retention_reviews" ADD CONSTRAINT "tenant_retention_reviews_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_retention_reviews" ADD CONSTRAINT "tenant_retention_reviews_tenant_id_requester_id_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","requester_id") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_retention_reviews" ADD CONSTRAINT "tenant_retention_reviews_tenant_id_approver_id_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","approver_id") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_retirement_tombstones" ADD CONSTRAINT "tenant_retirement_tombstones_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_retirement_tombstones" ADD CONSTRAINT "tenant_retirement_tombstones_retirement_review_id_tenant_retention_reviews_id_fk" FOREIGN KEY ("retirement_review_id") REFERENCES "public"."tenant_retention_reviews"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_retirement_tombstones" ADD CONSTRAINT "tenant_retirement_tombstones_tenant_id_retired_by_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","retired_by") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "deployment_instances_liveness_idx" ON "deployment_instances" USING btree ("manifest_hash","heartbeat_until");--> statement-breakpoint
CREATE INDEX "deployment_instances_release_idx" ON "deployment_instances" USING btree ("release_id","heartbeat_until");--> statement-breakpoint
CREATE INDEX "deployment_releases_created_idx" ON "deployment_releases" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "tenant_purge_plans_history_idx" ON "tenant_purge_plans" USING btree ("tenant_id","created_at");--> statement-breakpoint
CREATE INDEX "tenant_purge_receipts_history_idx" ON "tenant_purge_receipts" USING btree ("tenant_id","executed_at");--> statement-breakpoint
CREATE INDEX "tenant_retention_reviews_history_idx" ON "tenant_retention_reviews" USING btree ("tenant_id","owner","created_at");
--> statement-breakpoint
-- Reviewed scope is immutable even when progress, approval, and failure metadata changes.
CREATE FUNCTION protect_governance_evidence() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  mutable_fields text[];
BEGIN
  CASE TG_TABLE_NAME
    WHEN 'deployment_manifests', 'deployment_artifact_tombstones', 'tenant_purge_receipts' THEN
      mutable_fields := ARRAY[]::text[];
    WHEN 'deployment_releases' THEN
      mutable_fields := ARRAY['status','generation','reviewed_at','activated_at','failure_code','updated_at'];
    WHEN 'deployment_release_steps' THEN
      mutable_fields := ARRAY['status','attempt','execution_token','lease_until','failure_code','blockers','started_at','completed_at'];
      IF NEW.attempt < OLD.attempt THEN
        RAISE EXCEPTION 'Deployment step attempt cannot move backwards' USING ERRCODE = '23514';
      END IF;
    WHEN 'tenant_retention_reviews' THEN
      mutable_fields := ARRAY['status','approver_id','row_version','blockers','failure_code','approved_at','executed_at','cancelled_at'];
    WHEN 'tenant_purge_plans' THEN
      mutable_fields := ARRAY['status','approver_id','executor_id','row_version','blockers','failure_code','approved_at','executed_at'];
    WHEN 'tenant_retirement_tombstones' THEN
      mutable_fields := ARRAY['external_disposition'];
      IF OLD.external_disposition = 'verified_settled' AND NEW.external_disposition <> OLD.external_disposition THEN
        RAISE EXCEPTION 'External retirement proof cannot be revoked' USING ERRCODE = '23514';
      END IF;
    ELSE
      RAISE EXCEPTION 'Unknown governance evidence table';
  END CASE;
  IF (to_jsonb(NEW) - mutable_fields) IS DISTINCT FROM (to_jsonb(OLD) - mutable_fields) THEN
    RAISE EXCEPTION 'Reviewed governance scope cannot be changed' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER deployment_manifest_evidence_guard BEFORE UPDATE ON deployment_manifests
FOR EACH ROW EXECUTE FUNCTION protect_governance_evidence();
--> statement-breakpoint
CREATE TRIGGER deployment_release_evidence_guard BEFORE UPDATE ON deployment_releases
FOR EACH ROW EXECUTE FUNCTION protect_governance_evidence();
--> statement-breakpoint
CREATE TRIGGER deployment_step_evidence_guard BEFORE UPDATE ON deployment_release_steps
FOR EACH ROW EXECUTE FUNCTION protect_governance_evidence();
--> statement-breakpoint
CREATE TRIGGER deployment_tombstone_evidence_guard BEFORE UPDATE ON deployment_artifact_tombstones
FOR EACH ROW EXECUTE FUNCTION protect_governance_evidence();
--> statement-breakpoint
CREATE TRIGGER retention_review_evidence_guard BEFORE UPDATE ON tenant_retention_reviews
FOR EACH ROW EXECUTE FUNCTION protect_governance_evidence();
--> statement-breakpoint
CREATE TRIGGER purge_plan_evidence_guard BEFORE UPDATE ON tenant_purge_plans
FOR EACH ROW EXECUTE FUNCTION protect_governance_evidence();
--> statement-breakpoint
CREATE TRIGGER purge_receipt_evidence_guard BEFORE UPDATE ON tenant_purge_receipts
FOR EACH ROW EXECUTE FUNCTION protect_governance_evidence();
--> statement-breakpoint
CREATE TRIGGER retirement_tombstone_evidence_guard BEFORE UPDATE ON tenant_retirement_tombstones
FOR EACH ROW EXECUTE FUNCTION protect_governance_evidence();
--> statement-breakpoint
INSERT INTO deployment_controls (id) VALUES ('global') ON CONFLICT DO NOTHING;
--> statement-breakpoint
ALTER TABLE tenant_module_graphs DROP CONSTRAINT tenant_module_graph_preset;
--> statement-breakpoint
ALTER TABLE tenant_module_graphs ADD CONSTRAINT tenant_module_graph_preset
CHECK (preset IS NULL OR preset IN ('standard','core','reports','without-work','without-business','custom'));