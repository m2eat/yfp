CREATE TABLE "module_job_quarantines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid,
	"job_id" uuid,
	"transport_id" uuid NOT NULL,
	"queue_name" text NOT NULL,
	"reason" text NOT NULL,
	"payload" jsonb,
	"payload_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "module_job_quarantines_queue_name_transport_id_unique" UNIQUE("queue_name","transport_id"),
	CONSTRAINT "module_job_quarantine_reason" CHECK (length("module_job_quarantines"."reason") > 0 and length("module_job_quarantines"."queue_name") > 0 and "module_job_quarantines"."payload_hash" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
CREATE TABLE "module_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"key" text NOT NULL,
	"owner" text NOT NULL,
	"action" text NOT NULL,
	"contract_version" integer NOT NULL,
	"contract_hash" text NOT NULL,
	"module_version" text NOT NULL,
	"deployment_hash" text NOT NULL,
	"queue_name" text NOT NULL,
	"purpose" text NOT NULL,
	"actor_id" uuid,
	"system_source" text,
	"source_owner" text NOT NULL,
	"source_key" text NOT NULL,
	"source_invocation_id" uuid NOT NULL,
	"source_actor_id" uuid,
	"parent_job_id" uuid,
	"authorization_version" integer NOT NULL,
	"epochs" jsonb NOT NULL,
	"required_module_ids" text[] NOT NULL,
	"payload" jsonb NOT NULL,
	"payload_hash" text NOT NULL,
	"dedupe_key" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"reason" text,
	"transport_id" uuid,
	"available_at" timestamp with time zone DEFAULT now() NOT NULL,
	"attempt" integer DEFAULT 0 NOT NULL,
	"failure_count" integer DEFAULT 0 NOT NULL,
	"fence" integer DEFAULT 0 NOT NULL,
	"worker_id" uuid,
	"lease_token" uuid,
	"lease_until" timestamp with time zone,
	"current_invocation_id" uuid,
	"broker_retry_count" integer,
	"finalized_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "module_jobs_tenant_id_key_dedupe_key_unique" UNIQUE("tenant_id","key","dedupe_key"),
	CONSTRAINT "module_job_identity" CHECK ("module_jobs"."owner" ~ '^[a-z][a-z0-9-]*$' and "module_jobs"."source_owner" ~ '^[a-z][a-z0-9-]*$' and length("module_jobs"."action") between 1 and 100 and length("module_jobs"."key") between 1 and 100 and length("module_jobs"."queue_name") between 1 and 100 and length("module_jobs"."module_version") between 1 and 200),
	CONSTRAINT "module_job_hashes" CHECK ("module_jobs"."contract_hash" ~ '^[a-f0-9]{64}$' and "module_jobs"."payload_hash" ~ '^[a-f0-9]{64}$' and "module_jobs"."deployment_hash" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "module_job_authority" CHECK (("module_jobs"."actor_id" is not null and "module_jobs"."system_source" is null) or ("module_jobs"."actor_id" is null and "module_jobs"."system_source" is not null and length("module_jobs"."system_source") between 1 and 100)),
	CONSTRAINT "module_job_source" CHECK (length("module_jobs"."source_key") between 1 and 500 and length("module_jobs"."dedupe_key") between 1 and 500),
	CONSTRAINT "module_job_versions" CHECK ("module_jobs"."contract_version" > 0 and "module_jobs"."authorization_version" > 0 and "module_jobs"."attempt" >= 0 and "module_jobs"."failure_count" >= 0 and "module_jobs"."fence" >= "module_jobs"."attempt" and ("module_jobs"."broker_retry_count" is null or "module_jobs"."broker_retry_count" >= 0)),
	CONSTRAINT "module_job_snapshot" CHECK (jsonb_typeof("module_jobs"."epochs") = 'array' and jsonb_array_length("module_jobs"."epochs") > 0 and cardinality("module_jobs"."required_module_ids") > 0 and "module_jobs"."owner" = any("module_jobs"."required_module_ids") and "module_jobs"."source_owner" = any("module_jobs"."required_module_ids") and jsonb_typeof("module_jobs"."payload") = 'object'),
	CONSTRAINT "module_job_purpose" CHECK ("module_jobs"."purpose" in ('ordinary','schedule','cleanup')),
	CONSTRAINT "module_job_status" CHECK ("module_jobs"."status" in ('queued','running','retry_wait','completed','failed','cancelled','quarantined')),
	CONSTRAINT "module_job_lease" CHECK (("module_jobs"."status" = 'running' and "module_jobs"."lease_token" is not null and "module_jobs"."lease_until" is not null and "module_jobs"."worker_id" is not null and "module_jobs"."current_invocation_id" is not null and "module_jobs"."transport_id" is not null and "module_jobs"."broker_retry_count" is not null and "module_jobs"."attempt" > 0) or ("module_jobs"."status" <> 'running' and "module_jobs"."lease_token" is null and "module_jobs"."lease_until" is null)),
	CONSTRAINT "module_job_completion" CHECK (("module_jobs"."status" in ('queued','running','retry_wait') and "module_jobs"."completed_at" is null and "module_jobs"."finalized_at" is null) or ("module_jobs"."status" = 'completed' and "module_jobs"."completed_at" is not null and "module_jobs"."reason" is null) or ("module_jobs"."status" in ('failed','cancelled','quarantined') and "module_jobs"."completed_at" is not null and "module_jobs"."reason" is not null and length("module_jobs"."reason") > 0))
);
--> statement-breakpoint
ALTER TABLE "directory_sync_states" ADD COLUMN "job_id" uuid;--> statement-breakpoint
ALTER TABLE "feishu_callback_events" ADD COLUMN "job_id" uuid;--> statement-breakpoint
ALTER TABLE "feishu_chat_sync_states" ADD COLUMN "job_id" uuid;--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD COLUMN "job_id" uuid;--> statement-breakpoint
ALTER TABLE "module_invocations" ADD COLUMN "job_id" uuid;--> statement-breakpoint
ALTER TABLE "module_invocations" ADD COLUMN "job_fence" integer;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "job_id" uuid;--> statement-breakpoint
ALTER TABLE "module_job_quarantines" ADD CONSTRAINT "module_job_quarantines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "module_jobs" ADD CONSTRAINT "module_jobs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "module_job_quarantine_tenant_idx" ON "module_job_quarantines" USING btree ("tenant_id","created_at");--> statement-breakpoint
CREATE INDEX "module_jobs_tenant_history_idx" ON "module_jobs" USING btree ("tenant_id","created_at");--> statement-breakpoint
CREATE INDEX "module_jobs_route_pending_idx" ON "module_jobs" USING btree ("queue_name","status","available_at");--> statement-breakpoint
CREATE INDEX "module_jobs_lease_idx" ON "module_jobs" USING btree ("status","lease_until");--> statement-breakpoint
ALTER TABLE "module_invocations" ADD CONSTRAINT "module_invocation_job" CHECK (("module_invocations"."job_id" is null and "module_invocations"."job_fence" is null) or ("module_invocations"."job_id" is not null and "module_invocations"."job_fence" is not null and "module_invocations"."job_fence" > 0));
--> statement-breakpoint
-- M07 cutover is intentionally destructive only for unversioned, unprovable work.
-- Stop every old API/Worker writer before applying this migration.
LOCK TABLE runs, agent_run_inputs, agent_run_links, notification_deliveries, feishu_callback_events,
  directory_sync_states, feishu_chat_sync_states IN ACCESS EXCLUSIVE MODE;
--> statement-breakpoint
DO $$
DECLARE
  legacy_names text[] := ARRAY[
    'agent-run',
    'agent-management',
    'notification',
    'report-submitted',
    'report-reminder',
    'directory-sync',
    'chat-sync',
    'feishu-callback',
    'collaboration-attachment-cleanup'
  ];
BEGIN
  -- A fresh database has no pg-boss installation yet. Dynamic SQL keeps that supported.
  IF to_regclass('pgboss.job') IS NOT NULL THEN
    EXECUTE $cutover$
      WITH legacy AS (
        SELECT native.id, native.name, native.data
        FROM pgboss.job AS native
        WHERE native.name = ANY($1)
          AND native.state::text IN ('created', 'retry', 'active')
      ),
      evidence AS (
        INSERT INTO module_job_quarantines (
          tenant_id, job_id, transport_id, queue_name, reason, payload, payload_hash
        )
        SELECT
          CASE legacy.name
            WHEN 'agent-run' THEN (
              SELECT run.tenant_id
              FROM runs AS run
              WHERE run.id = CASE
                WHEN legacy.data->>'runId' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                  THEN (legacy.data->>'runId')::uuid
              END
            )
            WHEN 'notification' THEN (
              SELECT delivery.tenant_id
              FROM notification_deliveries AS delivery
              WHERE delivery.id = CASE
                WHEN legacy.data->>'deliveryId' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                  THEN (legacy.data->>'deliveryId')::uuid
              END
            )
            WHEN 'feishu-callback' THEN (
              SELECT event.tenant_id
              FROM feishu_callback_events AS event
              WHERE event.event_id = legacy.data->>'eventId'
            )
            WHEN 'report-submitted' THEN (
              SELECT report.tenant_id
              FROM reports AS report
              WHERE report.id = CASE
                WHEN legacy.data->>'reportId' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                  THEN (legacy.data->>'reportId')::uuid
              END
            )
            WHEN 'agent-management' THEN (
              SELECT project.tenant_id
              FROM projects AS project
              WHERE project.id = CASE
                WHEN legacy.data->>'projectId' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                  THEN (legacy.data->>'projectId')::uuid
              END
                AND project.tenant_id = CASE
                  WHEN legacy.data->>'tenantId' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                    THEN (legacy.data->>'tenantId')::uuid
                END
            )
            WHEN 'directory-sync' THEN (
              SELECT state.tenant_id
              FROM directory_sync_states AS state
              WHERE state.tenant_id = CASE
                WHEN legacy.data->>'tenantId' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                  THEN (legacy.data->>'tenantId')::uuid
              END
                AND state.status IN ('queued', 'running')
            )
            WHEN 'chat-sync' THEN (
              SELECT state.tenant_id
              FROM feishu_chat_sync_states AS state
              WHERE state.tenant_id = CASE
                WHEN legacy.data->>'tenantId' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                  THEN (legacy.data->>'tenantId')::uuid
              END
                AND state.status IN ('queued', 'running')
            )
            ELSE NULL
          END,
          NULL,
          legacy.id,
          legacy.name,
          'LEGACY_UNVERSIONED_TRANSPORT_QUARANTINED',
          CASE
            WHEN octet_length(COALESCE(legacy.data, 'null'::jsonb)::text) <= 65536 THEN legacy.data
            ELSE NULL
          END,
          encode(sha256(convert_to(COALESCE(legacy.data, 'null'::jsonb)::text, 'UTF8')), 'hex')
        FROM legacy
        ON CONFLICT (queue_name, transport_id) DO NOTHING
        RETURNING transport_id
      )
      UPDATE pgboss.job AS native
      SET state = 'cancelled'::pgboss.job_state,
          completed_on = clock_timestamp()
      FROM legacy
      WHERE native.id = legacy.id
        AND native.name = legacy.name
        AND native.state::text IN ('created', 'retry', 'active')
    $cutover$ USING legacy_names;
  END IF;

  IF to_regclass('pgboss.schedule') IS NOT NULL THEN
    EXECUTE 'DELETE FROM pgboss.schedule WHERE name = ANY($1)' USING legacy_names;
  END IF;
END;
$$;
--> statement-breakpoint
-- Legacy rows have no verified enqueue-time epoch or authority. They are terminalized,
-- never bound to a fabricated module job and never replayed.
WITH legacy_runs AS (
  SELECT tenant_id, id
  FROM runs
  WHERE status IN ('queued', 'running')
  FOR UPDATE
),
cancelled_inputs AS (
  UPDATE agent_run_inputs AS input
  SET status = 'cancelled'
  FROM legacy_runs
  WHERE input.tenant_id = legacy_runs.tenant_id
    AND input.run_id = legacy_runs.id
    AND input.status = 'queued'
),
cancelled_links AS (
  UPDATE agent_run_links AS link
  SET end_reason = 'M07_LEGACY_JOB_QUARANTINED'
  FROM legacy_runs
  WHERE link.tenant_id = legacy_runs.tenant_id
    AND link.run_id = legacy_runs.id
)
UPDATE runs AS run
SET status = 'cancelled',
  execution_token = gen_random_uuid(),
  error = 'M07_LEGACY_JOB_QUARANTINED',
  updated_at = clock_timestamp()
FROM legacy_runs
WHERE run.tenant_id = legacy_runs.tenant_id
  AND run.id = legacy_runs.id;
--> statement-breakpoint
UPDATE notification_deliveries
SET status = 'cancelled',
  error = 'M07_LEGACY_JOB_QUARANTINED',
  updated_at = clock_timestamp()
WHERE status = 'queued';
--> statement-breakpoint
UPDATE feishu_callback_events
SET status = 'rejected',
  error = 'M07_LEGACY_JOB_QUARANTINED'
WHERE status = 'queued';
--> statement-breakpoint
UPDATE directory_sync_states
SET status = 'failed',
  error = 'M07_LEGACY_JOB_QUARANTINED',
  updated_at = clock_timestamp()
WHERE status IN ('queued', 'running');
--> statement-breakpoint
UPDATE feishu_chat_sync_states
SET status = 'failed',
  error = 'M07_LEGACY_JOB_QUARANTINED',
  updated_at = clock_timestamp()
WHERE status IN ('queued', 'running');
--> statement-breakpoint
CREATE OR REPLACE FUNCTION guard_module_invocation() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE snapshot_ids text[];
BEGIN
  IF jsonb_typeof(NEW.epochs) IS DISTINCT FROM 'array' OR jsonb_array_length(NEW.epochs) = 0 THEN
    RAISE EXCEPTION 'Invocation requires an epoch snapshot' USING ERRCODE = '23514';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(NEW.epochs) AS stamp
    WHERE jsonb_typeof(stamp) IS DISTINCT FROM 'object'
      OR (stamp->>'moduleId') IS NULL OR (stamp->>'moduleId') !~ '^[a-z][a-z0-9-]*$'
      OR jsonb_typeof(stamp->'epoch') IS DISTINCT FROM 'number' OR (stamp->>'epoch') !~ '^[1-9][0-9]*$'
      OR jsonb_typeof(stamp->'configurationVersion') IS DISTINCT FROM 'number' OR (stamp->>'configurationVersion') !~ '^[1-9][0-9]*$'
      OR jsonb_typeof(stamp->'dependencies') IS DISTINCT FROM 'array') THEN
    RAISE EXCEPTION 'Invalid invocation epoch snapshot' USING ERRCODE = '23514';
  END IF;
  SELECT array_agg(stamp->>'moduleId') INTO snapshot_ids FROM jsonb_array_elements(NEW.epochs) AS stamp;
  IF cardinality(snapshot_ids) <> (SELECT count(DISTINCT id) FROM unnest(snapshot_ids) AS id)
    OR EXISTS (SELECT 1 FROM unnest(NEW.used_module_ids) AS id WHERE id IS NULL)
    OR cardinality(NEW.used_module_ids) <> (SELECT count(DISTINCT id) FROM unnest(NEW.used_module_ids) AS id)
    OR NOT (NEW.used_module_ids <@ snapshot_ids) THEN
    RAISE EXCEPTION 'Invocation used modules must be a unique subset of its original snapshot' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW IS DISTINCT FROM OLD THEN
    IF OLD.status <> 'active'
      OR ROW(NEW.id, NEW.tenant_id, NEW.actor_id, NEW.system_source, NEW.owner, NEW.action,
        NEW.authorization_version, NEW.job_id, NEW.job_fence, NEW.epochs, NEW.created_at)
        IS DISTINCT FROM ROW(OLD.id, OLD.tenant_id, OLD.actor_id, OLD.system_source, OLD.owner, OLD.action,
          OLD.authorization_version, OLD.job_id, OLD.job_fence, OLD.epochs, OLD.created_at)
      OR NOT (OLD.used_module_ids <@ NEW.used_module_ids) THEN
      RAISE EXCEPTION 'Invocation identity, job fence, admission snapshot and terminal outcomes are immutable' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION guard_module_job() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  old_terminal boolean;
  new_terminal boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    RETURN NEW;
  END IF;
  old_terminal := OLD.status IN ('completed', 'failed', 'cancelled', 'quarantined');
  new_terminal := NEW.status IN ('completed', 'failed', 'cancelled', 'quarantined');


  IF ROW(
    NEW.id, NEW.tenant_id, NEW.key, NEW.owner, NEW.action, NEW.contract_version, NEW.contract_hash,
    NEW.module_version, NEW.deployment_hash, NEW.queue_name, NEW.purpose, NEW.actor_id, NEW.system_source,
    NEW.source_owner, NEW.source_key, NEW.source_invocation_id, NEW.source_actor_id, NEW.parent_job_id,
    NEW.authorization_version, NEW.epochs, NEW.required_module_ids, NEW.payload, NEW.payload_hash,
    NEW.dedupe_key, NEW.created_at
  ) IS DISTINCT FROM ROW(
    OLD.id, OLD.tenant_id, OLD.key, OLD.owner, OLD.action, OLD.contract_version, OLD.contract_hash,
    OLD.module_version, OLD.deployment_hash, OLD.queue_name, OLD.purpose, OLD.actor_id, OLD.system_source,
    OLD.source_owner, OLD.source_key, OLD.source_invocation_id, OLD.source_actor_id, OLD.parent_job_id,
    OLD.authorization_version, OLD.epochs, OLD.required_module_ids, OLD.payload, OLD.payload_hash,
    OLD.dedupe_key, OLD.created_at
  ) THEN
    RAISE EXCEPTION 'Module job original metadata is immutable' USING ERRCODE = '23514';
  END IF;

  IF NEW.attempt < OLD.attempt OR NEW.failure_count < OLD.failure_count OR NEW.fence < OLD.fence THEN
    RAISE EXCEPTION 'Module job attempt, failure count and fence are monotonic' USING ERRCODE = '23514';
  END IF;
  IF NEW.attempt > OLD.attempt + 1 THEN
    RAISE EXCEPTION 'Module job attempt may advance by one claimed execution' USING ERRCODE = '23514';
  END IF;
  IF NEW.attempt = OLD.attempt + 1 THEN
    IF NEW.status <> 'running' OR NEW.fence <> OLD.fence + 1 THEN
      RAISE EXCEPTION 'Module job claim must create a single new fenced running attempt' USING ERRCODE = '23514';
    END IF;
    IF NEW.lease_until <= clock_timestamp() THEN
      RAISE EXCEPTION 'Module job claim requires a future lease deadline' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.status = 'running' AND OLD.status <> 'running' THEN
    RAISE EXCEPTION 'Module job running transition requires a new attempt' USING ERRCODE = '23514';
  END IF;

  IF NEW.status IS DISTINCT FROM OLD.status AND NEW.fence <> OLD.fence + 1 THEN
    RAISE EXCEPTION 'Module job status transition must invalidate the prior fence' USING ERRCODE = '23514';
  END IF;

  IF OLD.status = 'running' AND NEW.status = 'running' AND NEW.attempt = OLD.attempt THEN
    IF ROW(NEW.worker_id, NEW.lease_token, NEW.current_invocation_id, NEW.transport_id, NEW.broker_retry_count)
      IS DISTINCT FROM ROW(OLD.worker_id, OLD.lease_token, OLD.current_invocation_id, OLD.transport_id, OLD.broker_retry_count) THEN
      RAISE EXCEPTION 'Module job active lease identity may change only with a new attempt' USING ERRCODE = '23514';
    END IF;
    IF NEW.lease_until IS DISTINCT FROM OLD.lease_until THEN
      IF OLD.lease_until <= clock_timestamp() THEN
        RAISE EXCEPTION 'Expired module job leases cannot be renewed' USING ERRCODE = '23514';
      END IF;
      IF NEW.lease_until <= OLD.lease_until THEN
        RAISE EXCEPTION 'Module job lease renewal must move its deadline forward' USING ERRCODE = '23514';
      END IF;
    END IF;
  END IF;

  IF old_terminal THEN
    IF NEW.status IS DISTINCT FROM OLD.status
      OR ROW(
        NEW.id, NEW.tenant_id, NEW.key, NEW.owner, NEW.action, NEW.contract_version, NEW.contract_hash,
        NEW.module_version, NEW.deployment_hash, NEW.queue_name, NEW.purpose, NEW.actor_id, NEW.system_source,
        NEW.source_owner, NEW.source_key, NEW.source_invocation_id, NEW.source_actor_id, NEW.parent_job_id,
        NEW.authorization_version, NEW.epochs, NEW.required_module_ids, NEW.payload, NEW.payload_hash,
        NEW.dedupe_key, NEW.reason, NEW.transport_id, NEW.available_at, NEW.attempt, NEW.failure_count,
        NEW.fence, NEW.worker_id, NEW.lease_token, NEW.lease_until, NEW.current_invocation_id,
        NEW.broker_retry_count, NEW.created_at, NEW.completed_at
      ) IS DISTINCT FROM ROW(
        OLD.id, OLD.tenant_id, OLD.key, OLD.owner, OLD.action, OLD.contract_version, OLD.contract_hash,
        OLD.module_version, OLD.deployment_hash, OLD.queue_name, OLD.purpose, OLD.actor_id, OLD.system_source,
        OLD.source_owner, OLD.source_key, OLD.source_invocation_id, OLD.source_actor_id, OLD.parent_job_id,
        OLD.authorization_version, OLD.epochs, OLD.required_module_ids, OLD.payload, OLD.payload_hash,
        OLD.dedupe_key, OLD.reason, OLD.transport_id, OLD.available_at, OLD.attempt, OLD.failure_count,
        OLD.fence, OLD.worker_id, OLD.lease_token, OLD.lease_until, OLD.current_invocation_id,
        OLD.broker_retry_count, OLD.created_at, OLD.completed_at
      ) THEN
      RAISE EXCEPTION 'Terminal module jobs cannot be revived or rewritten' USING ERRCODE = '23514';
    END IF;
    IF OLD.finalized_at IS NOT NULL AND NEW.finalized_at IS DISTINCT FROM OLD.finalized_at THEN
      RAISE EXCEPTION 'Module job finalization is immutable once recorded' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.finalized_at IS NOT NULL OR NOT new_terminal AND OLD.finalized_at IS NOT NULL THEN
    RAISE EXCEPTION 'Only terminal module jobs may be finalized' USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER module_job_guard BEFORE INSERT OR UPDATE ON module_jobs
FOR EACH ROW EXECUTE FUNCTION guard_module_job();