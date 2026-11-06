CREATE TABLE "external_operation_receipts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"provider_app_id" text NOT NULL,
	"provider_tenant_key" text NOT NULL,
	"event_id" text NOT NULL,
	"message_id" text NOT NULL,
	"reader_open_id" text NOT NULL,
	"read_at" timestamp with time zone NOT NULL,
	"receipt_hash" text NOT NULL,
	"operation_id" uuid,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "external_receipt_provider_event_message_unique" UNIQUE("provider_app_id","provider_tenant_key","event_id","message_id"),
	CONSTRAINT "external_receipt_identity" CHECK (length("external_operation_receipts"."provider_app_id") between 1 and 200 and length("external_operation_receipts"."provider_tenant_key") between 1 and 200 and length("external_operation_receipts"."event_id") between 1 and 200 and length("external_operation_receipts"."message_id") between 1 and 500 and length("external_operation_receipts"."reader_open_id") between 1 and 200 and "external_operation_receipts"."receipt_hash" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
CREATE TABLE "external_operations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"owner" text NOT NULL,
	"action" text NOT NULL,
	"contract_version" integer NOT NULL,
	"contract_hash" text NOT NULL,
	"module_version" text NOT NULL,
	"deployment_hash" text NOT NULL,
	"provider" text DEFAULT 'feishu' NOT NULL,
	"provider_app_id" text NOT NULL,
	"provider_tenant_key" text NOT NULL,
	"source_kind" text NOT NULL,
	"source_id" uuid NOT NULL,
	"source_owner" text NOT NULL,
	"source_key" text NOT NULL,
	"source_invocation_id" uuid NOT NULL,
	"source_job_id" uuid,
	"source_job_fence" integer,
	"source_actor_id" uuid,
	"actor_id" uuid,
	"system_source" text,
	"authorization_version" integer NOT NULL,
	"epochs" jsonb NOT NULL,
	"required_module_ids" text[] NOT NULL,
	"request" jsonb NOT NULL,
	"request_hash" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"parent_operation_id" uuid,
	"status" text DEFAULT 'unknown_external' NOT NULL,
	"reason" text,
	"external_id" text,
	"response_code" integer,
	"response_hash" text,
	"authorized_at" timestamp with time zone DEFAULT now() NOT NULL,
	"settled_at" timestamp with time zone,
	"external_read_at" timestamp with time zone,
	"last_verified_at" timestamp with time zone,
	"verification_status" text,
	"verification_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "external_operation_source_action_unique" UNIQUE("tenant_id","source_kind","source_id","action"),
	CONSTRAINT "external_operation_provider_key_unique" UNIQUE("tenant_id","provider_app_id","provider_tenant_key","action","idempotency_key"),
	CONSTRAINT "external_operation_identity" CHECK ("external_operations"."owner" in ('notifications','feishu') and "external_operations"."source_owner" ~ '^[a-z][a-z0-9-]*$' and "external_operations"."provider" = 'feishu' and length("external_operations"."provider_app_id") between 1 and 200 and length("external_operations"."provider_tenant_key") between 1 and 200 and length("external_operations"."source_key") between 1 and 500 and length("external_operations"."idempotency_key") between 1 and 500),
	CONSTRAINT "external_operation_action" CHECK ("external_operations"."action" in ('feishu.message.create','feishu.image.create','feishu.file.create') and "external_operations"."source_kind" in ('notification_delivery','feishu_self_message') and ("external_operations"."source_kind" <> 'feishu_self_message' or ("external_operations"."action" = 'feishu.message.create' and "external_operations"."owner" = 'feishu')) and ("external_operations"."source_kind" <> 'notification_delivery' or "external_operations"."owner" = 'notifications')),
	CONSTRAINT "external_operation_authority" CHECK (("external_operations"."actor_id" is not null and "external_operations"."system_source" is null) or ("external_operations"."actor_id" is null and "external_operations"."system_source" is not null and length("external_operations"."system_source") between 1 and 100)),
	CONSTRAINT "external_operation_job" CHECK (("external_operations"."source_job_id" is null and "external_operations"."source_job_fence" is null) or ("external_operations"."source_job_id" is not null and "external_operations"."source_job_fence" is not null and "external_operations"."source_job_fence" > 0)),
	CONSTRAINT "external_operation_snapshot" CHECK ("external_operations"."authorization_version" > 0 and "external_operations"."contract_version" > 0 and jsonb_typeof("external_operations"."epochs") = 'array' and jsonb_array_length("external_operations"."epochs") > 0 and cardinality("external_operations"."required_module_ids") > 0 and "external_operations"."owner" = any("external_operations"."required_module_ids") and "external_operations"."source_owner" = any("external_operations"."required_module_ids") and 'feishu' = any("external_operations"."required_module_ids") and jsonb_typeof("external_operations"."request") = 'object'),
	CONSTRAINT "external_operation_hashes" CHECK ("external_operations"."contract_hash" ~ '^[a-f0-9]{64}$' and "external_operations"."deployment_hash" ~ '^[a-f0-9]{64}$' and "external_operations"."request_hash" ~ '^[a-f0-9]{64}$' and ("external_operations"."response_hash" is null or "external_operations"."response_hash" ~ '^[a-f0-9]{64}$')),
	CONSTRAINT "external_operation_outcome" CHECK (("external_operations"."status" = 'unknown_external' and "external_operations"."settled_at" is null and "external_operations"."external_id" is null) or ("external_operations"."status" = 'accepted' and "external_operations"."settled_at" is not null and "external_operations"."external_id" is not null and length("external_operations"."external_id") between 1 and 500 and "external_operations"."reason" is null) or ("external_operations"."status" = 'rejected' and "external_operations"."settled_at" is not null and "external_operations"."external_id" is null and "external_operations"."reason" is not null and length("external_operations"."reason") > 0)),
	CONSTRAINT "external_operation_receipt" CHECK ("external_operations"."external_read_at" is null or ("external_operations"."status" = 'accepted' and "external_operations"."action" = 'feishu.message.create')),
	CONSTRAINT "external_operation_verification" CHECK (("external_operations"."verification_status" is null and "external_operations"."last_verified_at" is null and "external_operations"."verification_reason" is null) or ("external_operations"."verification_status" is not null and "external_operations"."verification_status" in ('verified','unavailable','deleted') and "external_operations"."last_verified_at" is not null and "external_operations"."verification_reason" is not null))
);
--> statement-breakpoint
ALTER TABLE "external_operation_receipts" ADD CONSTRAINT "external_operation_receipts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "external_operations" ADD CONSTRAINT "external_operations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "external_receipt_reference_idx" ON "external_operation_receipts" USING btree ("tenant_id","provider_app_id","provider_tenant_key","message_id");--> statement-breakpoint
CREATE INDEX "external_operation_tenant_history_idx" ON "external_operations" USING btree ("tenant_id","authorized_at");--> statement-breakpoint
CREATE INDEX "external_operation_reference_idx" ON "external_operations" USING btree ("provider_app_id","provider_tenant_key","external_id");--> statement-breakpoint
CREATE UNIQUE INDEX "external_operation_message_reference_unique" ON "external_operations" USING btree ("provider_app_id","provider_tenant_key","external_id") WHERE "external_operations"."action" = 'feishu.message.create' and "external_operations"."external_id" is not null;--> statement-breakpoint
CREATE INDEX "external_operation_parent_idx" ON "external_operations" USING btree ("tenant_id","parent_operation_id");
--> statement-breakpoint
CREATE FUNCTION guard_external_operation() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  snapshot_ids text[];
BEGIN
  IF jsonb_typeof(NEW.epochs) IS DISTINCT FROM 'array' OR jsonb_array_length(NEW.epochs) = 0 THEN
    RAISE EXCEPTION 'External operation requires an original epoch snapshot' USING ERRCODE = '23514';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(NEW.epochs) AS stamp
    WHERE jsonb_typeof(stamp) IS DISTINCT FROM 'object'
      OR (stamp->>'moduleId') IS NULL OR (stamp->>'moduleId') !~ '^[a-z][a-z0-9-]*$'
      OR jsonb_typeof(stamp->'epoch') IS DISTINCT FROM 'number' OR (stamp->>'epoch') !~ '^[1-9][0-9]*$'
      OR jsonb_typeof(stamp->'configurationVersion') IS DISTINCT FROM 'number' OR (stamp->>'configurationVersion') !~ '^[1-9][0-9]*$'
      OR jsonb_typeof(stamp->'dependencies') IS DISTINCT FROM 'array') THEN
    RAISE EXCEPTION 'External operation has an invalid original epoch snapshot' USING ERRCODE = '23514';
  END IF;
  SELECT array_agg(stamp->>'moduleId') INTO snapshot_ids FROM jsonb_array_elements(NEW.epochs) AS stamp;
  IF cardinality(snapshot_ids) <> (SELECT count(DISTINCT id) FROM unnest(snapshot_ids) AS id)
    OR EXISTS (SELECT 1 FROM unnest(NEW.required_module_ids) AS id WHERE id IS NULL)
    OR cardinality(NEW.required_module_ids) <> (SELECT count(DISTINCT id) FROM unnest(NEW.required_module_ids) AS id)
    OR NOT (NEW.required_module_ids <@ snapshot_ids)
    OR NOT (NEW.owner = ANY(NEW.required_module_ids))
    OR NOT (NEW.source_owner = ANY(NEW.required_module_ids))
    OR NOT ('feishu' = ANY(NEW.required_module_ids)) THEN
    RAISE EXCEPTION 'External operation required modules must be a unique subset of its original epoch snapshot' USING ERRCODE = '23514';
  END IF;

  IF (NEW.source_job_id IS NULL) IS DISTINCT FROM (NEW.source_job_fence IS NULL)
    OR (NEW.source_job_fence IS NOT NULL AND NEW.source_job_fence <= 0) THEN
    RAISE EXCEPTION 'External operation source job and fence must be recorded together' USING ERRCODE = '23514';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.status IS DISTINCT FROM 'unknown_external'
      OR NEW.reason IS NOT NULL
      OR NEW.external_id IS NOT NULL
      OR NEW.response_code IS NOT NULL
      OR NEW.response_hash IS NOT NULL
      OR NEW.settled_at IS NOT NULL
      OR NEW.external_read_at IS NOT NULL
      OR NEW.last_verified_at IS NOT NULL
      OR NEW.verification_status IS NOT NULL
      OR NEW.verification_reason IS NOT NULL THEN
      RAISE EXCEPTION 'External operations must start as unproven unknown requests' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  IF ROW(
    NEW.id, NEW.tenant_id, NEW.owner, NEW.action, NEW.contract_version, NEW.contract_hash, NEW.module_version,
    NEW.deployment_hash, NEW.provider, NEW.provider_app_id, NEW.provider_tenant_key, NEW.source_kind,
    NEW.source_id, NEW.source_owner, NEW.source_key, NEW.source_invocation_id, NEW.source_job_id,
    NEW.source_job_fence, NEW.source_actor_id, NEW.actor_id, NEW.system_source, NEW.authorization_version,
    NEW.epochs, NEW.required_module_ids, NEW.request, NEW.request_hash, NEW.idempotency_key,
    NEW.parent_operation_id, NEW.authorized_at, NEW.created_at
  ) IS DISTINCT FROM ROW(
    OLD.id, OLD.tenant_id, OLD.owner, OLD.action, OLD.contract_version, OLD.contract_hash, OLD.module_version,
    OLD.deployment_hash, OLD.provider, OLD.provider_app_id, OLD.provider_tenant_key, OLD.source_kind,
    OLD.source_id, OLD.source_owner, OLD.source_key, OLD.source_invocation_id, OLD.source_job_id,
    OLD.source_job_fence, OLD.source_actor_id, OLD.actor_id, OLD.system_source, OLD.authorization_version,
    OLD.epochs, OLD.required_module_ids, OLD.request, OLD.request_hash, OLD.idempotency_key,
    OLD.parent_operation_id, OLD.authorized_at, OLD.created_at
  ) THEN
    RAISE EXCEPTION 'External operation original authorization metadata is immutable' USING ERRCODE = '23514';
  END IF;

  IF NEW.external_read_at IS NOT NULL
    AND (NEW.status IS DISTINCT FROM 'accepted' OR NEW.action IS DISTINCT FROM 'feishu.message.create') THEN
    RAISE EXCEPTION 'Only accepted Feishu messages can record an external read time' USING ERRCODE = '23514';
  END IF;
  IF OLD.external_read_at IS NOT NULL
    AND (NEW.external_read_at IS NULL OR NEW.external_read_at > OLD.external_read_at) THEN
    RAISE EXCEPTION 'External read time must retain the earliest provider receipt' USING ERRCODE = '23514';
  END IF;

  IF (NEW.last_verified_at IS NULL) IS DISTINCT FROM (NEW.verification_status IS NULL)
    OR (NEW.last_verified_at IS NULL) IS DISTINCT FROM (NEW.verification_reason IS NULL) THEN
    RAISE EXCEPTION 'External verification time, status, and reason must be recorded together' USING ERRCODE = '23514';
  END IF;
  IF OLD.last_verified_at IS NOT NULL THEN
    IF NEW.last_verified_at IS NULL OR NEW.last_verified_at < OLD.last_verified_at THEN
      RAISE EXCEPTION 'External verification time cannot move backwards or be cleared' USING ERRCODE = '23514';
    END IF;
    IF NEW.last_verified_at = OLD.last_verified_at
      AND ROW(NEW.verification_status, NEW.verification_reason)
        IS DISTINCT FROM ROW(OLD.verification_status, OLD.verification_reason) THEN
      RAISE EXCEPTION 'External verification status and reason require a newer verification time' USING ERRCODE = '23514';
    END IF;
  END IF;

  IF OLD.status IN ('accepted', 'rejected') THEN
    IF NEW.status IS DISTINCT FROM OLD.status
      OR ROW(NEW.external_id, NEW.response_code, NEW.response_hash, NEW.reason, NEW.settled_at)
        IS DISTINCT FROM ROW(OLD.external_id, OLD.response_code, OLD.response_hash, OLD.reason, OLD.settled_at) THEN
      RAISE EXCEPTION 'Accepted and rejected external outcomes are immutable' USING ERRCODE = '23514';
    END IF;
  ELSIF OLD.status IS DISTINCT FROM 'unknown_external' THEN
    RAISE EXCEPTION 'External operation has an invalid prior outcome state' USING ERRCODE = '23514';
  ELSIF OLD.response_code IS NOT NULL OR OLD.response_hash IS NOT NULL OR OLD.reason IS NOT NULL THEN
    IF NEW.status IS DISTINCT FROM 'unknown_external'
      OR ROW(NEW.response_code, NEW.response_hash, NEW.reason)
        IS DISTINCT FROM ROW(OLD.response_code, OLD.response_hash, OLD.reason) THEN
      RAISE EXCEPTION 'Ambiguous external outcome evidence cannot be cleared, replaced, or dispatched again' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.status = 'unknown_external' THEN
    IF (NEW.response_hash IS NULL) IS DISTINCT FROM (NEW.reason IS NULL)
      OR (NEW.response_hash IS NULL AND NEW.response_code IS NOT NULL)
      OR (NEW.reason IS NOT NULL AND length(NEW.reason) = 0) THEN
      RAISE EXCEPTION 'Ambiguous external outcomes require an immutable response hash and reason' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.status IN ('accepted', 'rejected') THEN
    IF NEW.response_hash IS NULL THEN
      RAISE EXCEPTION 'External acceptance or rejection requires a response hash' USING ERRCODE = '23514';
    END IF;
  ELSE
    RAISE EXCEPTION 'External operation has an invalid outcome state' USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER external_operation_guard BEFORE INSERT OR UPDATE ON external_operations
FOR EACH ROW EXECUTE FUNCTION guard_external_operation();
--> statement-breakpoint
CREATE FUNCTION guard_external_operation_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF ROW(
      NEW.id, NEW.tenant_id, NEW.provider_app_id, NEW.provider_tenant_key, NEW.event_id, NEW.message_id,
      NEW.reader_open_id, NEW.read_at, NEW.receipt_hash, NEW.received_at
    ) IS DISTINCT FROM ROW(
      OLD.id, OLD.tenant_id, OLD.provider_app_id, OLD.provider_tenant_key, OLD.event_id, OLD.message_id,
      OLD.reader_open_id, OLD.read_at, OLD.receipt_hash, OLD.received_at
    ) THEN
      RAISE EXCEPTION 'External receipt original provider evidence is immutable' USING ERRCODE = '23514';
    END IF;
    IF OLD.operation_id IS NOT NULL AND NEW.operation_id IS DISTINCT FROM OLD.operation_id THEN
      RAISE EXCEPTION 'External receipt cannot be detached or reassigned' USING ERRCODE = '23514';
    END IF;
    IF NEW.operation_id IS NOT DISTINCT FROM OLD.operation_id THEN
      RETURN NEW;
    END IF;
  END IF;

  IF NEW.operation_id IS NOT NULL AND NOT EXISTS (
    SELECT 1
    FROM external_operations AS operation
    WHERE operation.id = NEW.operation_id
      AND operation.tenant_id = NEW.tenant_id
      AND operation.provider_app_id = NEW.provider_app_id
      AND operation.provider_tenant_key = NEW.provider_tenant_key
      AND operation.action = 'feishu.message.create'
      AND operation.status = 'accepted'
      AND operation.external_id = NEW.message_id
      AND operation.request->>'receiveIdType' = 'open_id'
      AND operation.request->>'receiveId' = NEW.reader_open_id
  ) THEN
    RAISE EXCEPTION 'External receipt may bind only to its exact accepted message operation' USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER external_operation_receipt_guard BEFORE INSERT OR UPDATE ON external_operation_receipts
FOR EACH ROW EXECUTE FUNCTION guard_external_operation_receipt();
--> statement-breakpoint
-- The v2 notification contract requires per-request external authorization.
-- Apply only with old API/Worker writers stopped; existing external effects are not undone.
CREATE FUNCTION guard_external_notification_job_protocol() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.key = 'notification' AND NEW.contract_version < 2 THEN
    RAISE EXCEPTION 'Notification jobs require the external-operation dispatch protocol' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER external_notification_job_protocol_guard BEFORE INSERT ON module_jobs
FOR EACH ROW EXECUTE FUNCTION guard_external_notification_job_protocol();
--> statement-breakpoint
UPDATE module_jobs
SET status = 'cancelled', reason = 'M08_EXTERNAL_PROTOCOL_REQUIRED', fence = fence + 1,
  lease_token = NULL, lease_until = NULL, completed_at = clock_timestamp(), updated_at = clock_timestamp()
WHERE key = 'notification' AND contract_version < 2 AND status IN ('queued', 'running', 'retry_wait');
--> statement-breakpoint
UPDATE module_invocations AS invocation
SET status = 'invalidated', failure_code = 'M08_EXTERNAL_PROTOCOL_REQUIRED', completed_at = clock_timestamp()
FROM module_jobs AS job
WHERE job.key = 'notification' AND job.contract_version < 2
  AND job.status = 'cancelled' AND job.reason = 'M08_EXTERNAL_PROTOCOL_REQUIRED'
  AND invocation.id = job.current_invocation_id AND invocation.tenant_id = job.tenant_id
  AND invocation.status = 'active';
--> statement-breakpoint
UPDATE notification_deliveries AS delivery
SET status = 'cancelled', error = 'M08_EXTERNAL_PROTOCOL_REQUIRED', updated_at = clock_timestamp()
FROM module_jobs AS job
WHERE job.key = 'notification' AND job.contract_version < 2
  AND job.status = 'cancelled' AND job.reason = 'M08_EXTERNAL_PROTOCOL_REQUIRED'
  AND delivery.job_id = job.id AND delivery.tenant_id = job.tenant_id AND delivery.status = 'queued';
--> statement-breakpoint
UPDATE module_jobs
SET finalized_at = clock_timestamp()
WHERE key = 'notification' AND contract_version < 2 AND status = 'cancelled'
  AND reason = 'M08_EXTERNAL_PROTOCOL_REQUIRED' AND finalized_at IS NULL;
--> statement-breakpoint
DO $$
BEGIN
  IF to_regclass('pgboss.job') IS NOT NULL THEN
    EXECUTE $cutover$
      UPDATE pgboss.job AS transport
      SET state = 'cancelled'::pgboss.job_state, completed_on = clock_timestamp()
      FROM module_jobs AS job
      WHERE job.key = 'notification' AND job.contract_version < 2
        AND job.status = 'cancelled' AND job.reason = 'M08_EXTERNAL_PROTOCOL_REQUIRED'
        AND transport.name = job.queue_name AND transport.id = job.transport_id
        AND transport.state::text IN ('created','retry','active')
    $cutover$;
  END IF;
END;
$$;