-- D03.1 coordinated maintenance cutover: stop old API/Worker writers first.
-- Apply through the reviewed migration runner; do not mix old/new management writers.
CREATE TABLE "decision_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"item_version" integer NOT NULL,
	"type" text NOT NULL,
	"actor_id" uuid,
	"from_status" text,
	"to_status" text NOT NULL,
	"reason" text NOT NULL,
	"details" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "decision_events_tenant_id_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "decision_events_tenant_id_item_id_item_version_unique" UNIQUE("tenant_id","item_id","item_version"),
	CONSTRAINT "decision_event_version" CHECK ("decision_events"."item_version" > 0),
	CONSTRAINT "decision_event_to_status" CHECK ("decision_events"."to_status" in ('open','awaiting_input','ready','executing','snoozed','closed')),
	CONSTRAINT "decision_event_from_status" CHECK ("decision_events"."from_status" is null or "decision_events"."from_status" in ('open','awaiting_input','ready','executing','snoozed','closed')),
	CONSTRAINT "decision_event_reason" CHECK (length(trim("decision_events"."reason")) > 0)
);
--> statement-breakpoint
ALTER TABLE "agent_management_actions" DROP CONSTRAINT "agent_management_action_status";--> statement-breakpoint
ALTER TABLE "agent_management_actions" DROP CONSTRAINT "agent_management_action_source";--> statement-breakpoint
DROP INDEX "agent_management_action_dedupe_idx";--> statement-breakpoint
ALTER TABLE "agent_management_actions" ADD COLUMN "cycle" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_management_actions" ADD COLUMN "previous_item_id" uuid;--> statement-breakpoint
ALTER TABLE "agent_management_actions" ADD COLUMN "condition_key" text DEFAULT 'legacy:unknown' NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_management_actions" ADD COLUMN "last_observed_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_management_actions" ADD COLUMN "closed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "agent_management_actions" ADD COLUMN "closure" jsonb;--> statement-breakpoint
ALTER TABLE "agent_management_actions" ADD COLUMN "proposal_id" uuid;--> statement-breakpoint
ALTER TABLE "agent_management_actions" ADD COLUMN "proposal_hash" text;--> statement-breakpoint

-- Preserve the original record before translating legacy state. Unknown closure is not proof of resolution.
INSERT INTO "decision_events" ("tenant_id", "item_id", "item_version", "type", "actor_id", "from_status", "to_status", "reason", "details", "created_at")
SELECT "tenant_id", "id", "row_version", 'legacy_migrated', NULL, NULL,
  CASE "status" WHEN 'waiting' THEN 'awaiting_input' WHEN 'resolved' THEN 'closed' WHEN 'dismissed' THEN 'closed' ELSE 'open' END,
  '迁移既有管理行动；原处置依据未记录，不能视为已核验。',
  jsonb_build_object('legacy', to_jsonb(action) - ARRAY['cycle','previous_item_id','condition_key','last_observed_at','closed_at','closure','proposal_id','proposal_hash']),
  "updated_at"
FROM "agent_management_actions" action;
--> statement-breakpoint
UPDATE "agent_management_actions"
SET "last_observed_at" = "updated_at",
  "closed_at" = CASE WHEN "status" IN ('resolved', 'dismissed') THEN "updated_at" ELSE NULL END,
  "closure" = CASE WHEN "status" IN ('resolved', 'dismissed') THEN jsonb_build_object(
    'kind', 'legacy_unknown', 'reason', '历史状态为 ' || "status" || '；原关闭依据未知。',
    'actorId', NULL, 'verifiedAt', "updated_at", 'objectVersion', "object_version",
    'sourceRefs', '[]'::jsonb, 'riskScope', NULL, 'reviewAt', NULL, 'proposalId', NULL
  ) ELSE NULL END,
  "status" = CASE "status" WHEN 'waiting' THEN 'awaiting_input' WHEN 'resolved' THEN 'closed' WHEN 'dismissed' THEN 'closed' ELSE 'open' END;
--> statement-breakpoint
ALTER TABLE "decision_events" ADD CONSTRAINT "decision_events_tenant_id_item_id_agent_management_actions_tenant_id_id_fk" FOREIGN KEY ("tenant_id","item_id") REFERENCES "public"."agent_management_actions"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decision_events" ADD CONSTRAINT "decision_events_tenant_id_actor_id_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","actor_id") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "decision_event_item_idx" ON "decision_events" USING btree ("tenant_id","item_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "decision_item_cycle_idx" ON "agent_management_actions" USING btree ("tenant_id","project_id","dedupe_key","cycle");--> statement-breakpoint
CREATE UNIQUE INDEX "decision_item_active_idx" ON "agent_management_actions" USING btree ("tenant_id","project_id","dedupe_key") WHERE "agent_management_actions"."status" <> 'closed';--> statement-breakpoint
ALTER TABLE "agent_management_actions" ADD CONSTRAINT "decision_item_cycle" CHECK ("agent_management_actions"."cycle" > 0);--> statement-breakpoint
ALTER TABLE "agent_management_actions" ADD CONSTRAINT "decision_item_closure" CHECK (("agent_management_actions"."status" = 'closed' and "agent_management_actions"."closed_at" is not null and "agent_management_actions"."closure" is not null) or ("agent_management_actions"."status" <> 'closed' and "agent_management_actions"."closed_at" is null and "agent_management_actions"."closure" is null));--> statement-breakpoint
ALTER TABLE "agent_management_actions" ADD CONSTRAINT "decision_item_snooze" CHECK ("agent_management_actions"."status" <> 'snoozed' or "agent_management_actions"."next_check_at" is not null);--> statement-breakpoint
ALTER TABLE "agent_management_actions" ADD CONSTRAINT "decision_item_proposal" CHECK (("agent_management_actions"."proposal_id" is null and "agent_management_actions"."proposal_hash" is null) or ("agent_management_actions"."proposal_id" is not null and "agent_management_actions"."proposal_hash" ~ '^[a-f0-9]{64}$'));--> statement-breakpoint
ALTER TABLE "agent_management_actions" ADD CONSTRAINT "agent_management_action_status" CHECK ("agent_management_actions"."status" in ('open','awaiting_input','ready','executing','snoozed','closed'));--> statement-breakpoint
ALTER TABLE "agent_management_actions" ADD CONSTRAINT "agent_management_action_source" CHECK ("agent_management_actions"."source" in ('rule','model','manual'));
--> statement-breakpoint
DO $$
DECLARE
  binding tenant_module_bindings%ROWTYPE;
  graph tenant_module_graphs%ROWTYPE;
  before_snapshot jsonb;
  after_snapshot jsonb;
BEGIN
  FOR binding IN SELECT * FROM tenant_module_bindings
    WHERE module_id = 'management' AND installed_version = '0.1.0' AND contract_version = 1
    FOR UPDATE
  LOOP
    SELECT * INTO STRICT graph FROM tenant_module_graphs WHERE tenant_id = binding.tenant_id FOR UPDATE;
    before_snapshot := jsonb_build_object(
      'moduleId', binding.module_id, 'state', binding.state, 'epoch', binding.epoch,
      'configurationVersion', binding.configuration_version, 'rowVersion', binding.row_version,
      'installedVersion', binding.installed_version, 'contractVersion', binding.contract_version,
      'protected', binding.protected, 'dependencies', binding.dependencies, 'retiredAt', binding.retired_at
    );
    UPDATE tenant_module_bindings SET installed_version = '0.2.0',
      epoch = epoch + 1, configuration_version = configuration_version + 1,
      row_version = row_version + 1, updated_at = clock_timestamp()
    WHERE tenant_id = binding.tenant_id AND module_id = binding.module_id;
    after_snapshot := before_snapshot || jsonb_build_object(
      'installedVersion', '0.2.0', 'epoch', binding.epoch + 1,
      'configurationVersion', binding.configuration_version + 1, 'rowVersion', binding.row_version + 1
    );
    -- Preserve the previously provisioned manifest as historical evidence.
    UPDATE tenant_module_graphs SET version = version + 1, updated_at = clock_timestamp()
    WHERE tenant_id = binding.tenant_id;
    INSERT INTO tenant_module_operations(
      tenant_id, kind, source, manifest_hash, status, expected_version, before_version, after_version,
      changed_module_ids, changes
    ) VALUES (
      binding.tenant_id, 'provision', 'migration', graph.manifest_hash, 'succeeded',
      graph.version, graph.version, graph.version + 1, ARRAY['management']::text[],
      jsonb_build_array(jsonb_build_object('moduleId', 'management', 'before', before_snapshot, 'after', after_snapshot))
    );
    UPDATE module_jobs SET status = 'cancelled', reason = 'D031_DECISION_CONTRACT_REQUIRED',
      fence = fence + 1, lease_token = NULL, lease_until = NULL,
      completed_at = clock_timestamp(), updated_at = clock_timestamp()
    WHERE tenant_id = binding.tenant_id AND 'management' = ANY(required_module_ids)
      AND status IN ('queued','running','retry_wait');
    UPDATE module_invocations SET status = 'invalidated',
      failure_code = 'D031_DECISION_CONTRACT_REQUIRED', completed_at = clock_timestamp()
    WHERE tenant_id = binding.tenant_id AND 'management' = ANY(used_module_ids) AND status = 'active';
  END LOOP;
END;
$$;
--> statement-breakpoint
-- Preserve owner finalization responsibility, without inventing business success.
DO $$
BEGIN
  IF to_regclass('pgboss.job') IS NOT NULL THEN
    EXECUTE $cutover$
      UPDATE pgboss.job AS transport
      SET state = 'cancelled'::pgboss.job_state, completed_on = clock_timestamp()
      FROM module_jobs AS job
      WHERE job.status = 'cancelled' AND job.reason = 'D031_DECISION_CONTRACT_REQUIRED'
        AND transport.name = job.queue_name AND transport.id = job.transport_id
        AND transport.state::text IN ('created','retry','active')
    $cutover$;
  END IF;
END;
$$;