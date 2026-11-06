CREATE TABLE "module_invocations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"actor_id" uuid,
	"system_source" text,
	"owner" text NOT NULL,
	"action" text NOT NULL,
	"authorization_version" integer NOT NULL,
	"epochs" jsonb NOT NULL,
	"used_module_ids" text[] NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"failure_code" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "module_invocation_authority" CHECK (("module_invocations"."actor_id" is not null and "module_invocations"."system_source" is null) or ("module_invocations"."actor_id" is null and "module_invocations"."system_source" is not null and length("module_invocations"."system_source") between 1 and 100)),
	CONSTRAINT "module_invocation_identity" CHECK ("module_invocations"."owner" ~ '^[a-z][a-z0-9-]*$' and length("module_invocations"."owner") <= 100 and length("module_invocations"."action") between 1 and 200),
	CONSTRAINT "module_invocation_snapshot" CHECK ("module_invocations"."authorization_version" > 0 and jsonb_typeof("module_invocations"."epochs") = 'array' and jsonb_array_length("module_invocations"."epochs") > 0 and cardinality("module_invocations"."used_module_ids") > 0 and "module_invocations"."owner" = any("module_invocations"."used_module_ids")),
	CONSTRAINT "module_invocation_outcome" CHECK (("module_invocations"."status" = 'active' and "module_invocations"."completed_at" is null and "module_invocations"."failure_code" is null) or ("module_invocations"."status" = 'completed' and "module_invocations"."completed_at" is not null and "module_invocations"."failure_code" is null) or ("module_invocations"."status" in ('failed','invalidated') and "module_invocations"."completed_at" is not null and "module_invocations"."failure_code" is not null and length("module_invocations"."failure_code") > 0))
);
--> statement-breakpoint
ALTER TABLE "tenant_module_operations" DROP CONSTRAINT "tenant_module_operation_kind";--> statement-breakpoint
ALTER TABLE "tenant_module_operations" DROP CONSTRAINT "tenant_module_operation_target";--> statement-breakpoint
ALTER TABLE "module_invocations" ADD CONSTRAINT "module_invocations_tenant_id_tenant_module_graphs_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant_module_graphs"("tenant_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "module_invocations" ADD CONSTRAINT "module_invocations_tenant_id_actor_id_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","actor_id") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "module_invocations_active_idx" ON "module_invocations" USING btree ("tenant_id","status");--> statement-breakpoint
ALTER TABLE "tenant_module_operations" ADD CONSTRAINT "tenant_module_operation_kind" CHECK ("tenant_module_operations"."kind" in ('provision','enable','disable','retire','close_admission'));--> statement-breakpoint
ALTER TABLE "tenant_module_operations" ADD CONSTRAINT "tenant_module_operation_target" CHECK (("tenant_module_operations"."kind" in ('provision','close_admission') and "tenant_module_operations"."module_id" is null) or ("tenant_module_operations"."kind" in ('enable','disable','retire') and "tenant_module_operations"."module_id" is not null));
--> statement-breakpoint
CREATE FUNCTION guard_module_invocation() RETURNS trigger LANGUAGE plpgsql AS $$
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
      OR ROW(NEW.id, NEW.tenant_id, NEW.actor_id, NEW.system_source, NEW.owner, NEW.action, NEW.authorization_version, NEW.epochs, NEW.created_at)
        IS DISTINCT FROM ROW(OLD.id, OLD.tenant_id, OLD.actor_id, OLD.system_source, OLD.owner, OLD.action, OLD.authorization_version, OLD.epochs, OLD.created_at)
      OR NOT (OLD.used_module_ids <@ NEW.used_module_ids) THEN
      RAISE EXCEPTION 'Invocation identity, admission snapshot and terminal outcomes are immutable' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER module_invocation_guard BEFORE INSERT OR UPDATE ON module_invocations
FOR EACH ROW EXECUTE FUNCTION guard_module_invocation();