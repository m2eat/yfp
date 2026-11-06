CREATE TABLE "tenant_module_bindings" (
	"tenant_id" uuid NOT NULL,
	"module_id" text NOT NULL,
	"state" text DEFAULT 'enabled' NOT NULL,
	"epoch" integer DEFAULT 1 NOT NULL,
	"configuration_version" integer DEFAULT 1 NOT NULL,
	"row_version" integer DEFAULT 1 NOT NULL,
	"installed_version" text NOT NULL,
	"contract_version" integer NOT NULL,
	"protected" boolean NOT NULL,
	"dependencies" text[] DEFAULT '{}'::text[] NOT NULL,
	"retired_at" timestamp with time zone,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tenant_module_bindings_tenant_id_module_id_pk" PRIMARY KEY("tenant_id","module_id"),
	CONSTRAINT "tenant_module_binding_identity" CHECK ("tenant_module_bindings"."module_id" ~ '^[a-z][a-z0-9-]*$' and length("tenant_module_bindings"."module_id") <= 100 and length("tenant_module_bindings"."installed_version") > 0),
	CONSTRAINT "tenant_module_binding_state" CHECK ("tenant_module_bindings"."state" in ('not_provisioned','disabled','enabling','enabled','draining','maintenance')),
	CONSTRAINT "tenant_module_binding_versions" CHECK ("tenant_module_bindings"."epoch" > 0 and "tenant_module_bindings"."configuration_version" > 0 and "tenant_module_bindings"."row_version" > 0 and "tenant_module_bindings"."contract_version" > 0),
	CONSTRAINT "tenant_module_binding_protected" CHECK (not "tenant_module_bindings"."protected" or ("tenant_module_bindings"."state" = 'enabled' and "tenant_module_bindings"."retired_at" is null)),
	CONSTRAINT "tenant_module_binding_retired" CHECK ("tenant_module_bindings"."retired_at" is null or "tenant_module_bindings"."state" = 'disabled'),
	CONSTRAINT "tenant_module_binding_no_self_dependency" CHECK (not ("tenant_module_bindings"."module_id" = any("tenant_module_bindings"."dependencies")))
);
--> statement-breakpoint
CREATE TABLE "tenant_module_graphs" (
	"tenant_id" uuid PRIMARY KEY NOT NULL,
	"version" integer DEFAULT 0 NOT NULL,
	"preset" text,
	"manifest_hash" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tenant_module_graph_version" CHECK ("tenant_module_graphs"."version" >= 0),
	CONSTRAINT "tenant_module_graph_preset" CHECK ("tenant_module_graphs"."preset" is null or "tenant_module_graphs"."preset" in ('standard','core','custom')),
	CONSTRAINT "tenant_module_graph_initialized" CHECK (("tenant_module_graphs"."version" = 0 and "tenant_module_graphs"."preset" is null and "tenant_module_graphs"."manifest_hash" is null) or ("tenant_module_graphs"."version" > 0 and "tenant_module_graphs"."preset" is not null and "tenant_module_graphs"."manifest_hash" is not null and "tenant_module_graphs"."manifest_hash" ~ '^[a-f0-9]{64}$'))
);
--> statement-breakpoint
CREATE TABLE "tenant_module_operations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"request_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"module_id" text,
	"source" text NOT NULL,
	"actor_id" uuid,
	"payload_hash" text,
	"manifest_hash" text NOT NULL,
	"status" text NOT NULL,
	"expected_version" integer NOT NULL,
	"before_version" integer NOT NULL,
	"after_version" integer NOT NULL,
	"changed_module_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"blockers" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"changes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"audit_event_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tenant_module_operations_tenant_id_request_id_unique" UNIQUE("tenant_id","request_id"),
	CONSTRAINT "tenant_module_operation_kind" CHECK ("tenant_module_operations"."kind" in ('provision','enable','disable','retire')),
	CONSTRAINT "tenant_module_operation_target" CHECK (("tenant_module_operations"."kind" = 'provision' and "tenant_module_operations"."module_id" is null) or ("tenant_module_operations"."kind" <> 'provision' and "tenant_module_operations"."module_id" is not null)),
	CONSTRAINT "tenant_module_operation_source" CHECK ("tenant_module_operations"."source" in ('administrator','bootstrap','migration')),
	CONSTRAINT "tenant_module_operation_actor" CHECK (("tenant_module_operations"."source" = 'migration' and "tenant_module_operations"."actor_id" is null and "tenant_module_operations"."audit_event_id" is null and "tenant_module_operations"."payload_hash" is null) or ("tenant_module_operations"."source" <> 'migration' and "tenant_module_operations"."actor_id" is not null and "tenant_module_operations"."audit_event_id" is not null and "tenant_module_operations"."payload_hash" is not null and "tenant_module_operations"."payload_hash" ~ '^[a-f0-9]{64}$')),
	CONSTRAINT "tenant_module_operation_manifest" CHECK ("tenant_module_operations"."manifest_hash" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "tenant_module_operation_versions" CHECK ("tenant_module_operations"."expected_version" >= 0 and "tenant_module_operations"."before_version" >= 0 and "tenant_module_operations"."after_version" >= "tenant_module_operations"."before_version" and "tenant_module_operations"."after_version" - "tenant_module_operations"."before_version" <= 1),
	CONSTRAINT "tenant_module_operation_arrays" CHECK (jsonb_typeof("tenant_module_operations"."blockers") = 'array' and jsonb_typeof("tenant_module_operations"."changes") = 'array'),
	CONSTRAINT "tenant_module_operation_outcome" CHECK (("tenant_module_operations"."status" = 'succeeded' and jsonb_array_length("tenant_module_operations"."blockers") = 0) or ("tenant_module_operations"."status" = 'failed' and jsonb_array_length("tenant_module_operations"."blockers") > 0 and "tenant_module_operations"."before_version" = "tenant_module_operations"."after_version"))
);
--> statement-breakpoint
ALTER TABLE "tenant_module_bindings" ADD CONSTRAINT "tenant_module_bindings_tenant_id_tenant_module_graphs_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant_module_graphs"("tenant_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_module_bindings" ADD CONSTRAINT "tenant_module_bindings_tenant_id_updated_by_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","updated_by") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_module_graphs" ADD CONSTRAINT "tenant_module_graphs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_module_operations" ADD CONSTRAINT "tenant_module_operations_tenant_id_tenant_module_graphs_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant_module_graphs"("tenant_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_module_operations" ADD CONSTRAINT "tenant_module_operations_audit_event_id_audit_events_id_fk" FOREIGN KEY ("audit_event_id") REFERENCES "public"."audit_events"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_module_operations" ADD CONSTRAINT "tenant_module_operations_tenant_id_actor_id_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","actor_id") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "tenant_module_bindings_state_idx" ON "tenant_module_bindings" USING btree ("module_id","state");--> statement-breakpoint
CREATE INDEX "tenant_module_operations_history_idx" ON "tenant_module_operations" USING btree ("tenant_id","created_at");
--> statement-breakpoint
CREATE FUNCTION guard_tenant_module_binding() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE configuration_changed boolean;
BEGIN
  IF EXISTS (SELECT 1 FROM unnest(NEW.dependencies) AS dependency
    WHERE dependency IS NULL OR dependency !~ '^[a-z][a-z0-9-]*$' OR length(dependency) > 100)
    OR cardinality(NEW.dependencies) <> (SELECT count(DISTINCT dependency) FROM unnest(NEW.dependencies) AS dependency) THEN
    RAISE EXCEPTION 'Invalid module dependency identifiers' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW IS DISTINCT FROM OLD THEN
    IF NEW.tenant_id <> OLD.tenant_id OR NEW.module_id <> OLD.module_id OR OLD.retired_at IS NOT NULL THEN
      RAISE EXCEPTION 'Module identity and retired bindings are immutable' USING ERRCODE = '23514';
    END IF;
    IF OLD.protected AND NOT NEW.protected THEN
      RAISE EXCEPTION 'Module protection cannot be reduced' USING ERRCODE = '23514';
    END IF;
    IF NEW.epoch < OLD.epoch OR NEW.configuration_version < OLD.configuration_version OR NEW.row_version <= OLD.row_version THEN
      RAISE EXCEPTION 'Module versions must advance monotonically' USING ERRCODE = '23514';
    END IF;
    configuration_changed := ROW(NEW.installed_version, NEW.contract_version, NEW.protected, NEW.dependencies)
      IS DISTINCT FROM ROW(OLD.installed_version, OLD.contract_version, OLD.protected, OLD.dependencies);
    IF (configuration_changed OR NEW.state IS DISTINCT FROM OLD.state OR NEW.retired_at IS DISTINCT FROM OLD.retired_at)
      AND NEW.epoch <= OLD.epoch THEN
      RAISE EXCEPTION 'Module state or configuration changes require a new epoch' USING ERRCODE = '23514';
    END IF;
    IF configuration_changed AND NEW.configuration_version <= OLD.configuration_version THEN
      RAISE EXCEPTION 'Module configuration changes require a new configuration version' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER tenant_module_binding_guard BEFORE INSERT OR UPDATE ON tenant_module_bindings
FOR EACH ROW EXECUTE FUNCTION guard_tenant_module_binding();
--> statement-breakpoint
CREATE FUNCTION guard_tenant_module_graph() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW IS DISTINCT FROM OLD AND (NEW.tenant_id <> OLD.tenant_id OR NEW.version <= OLD.version) THEN
    RAISE EXCEPTION 'Module graph identity is immutable and version must advance' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER tenant_module_graph_guard BEFORE UPDATE ON tenant_module_graphs
FOR EACH ROW EXECUTE FUNCTION guard_tenant_module_graph();
--> statement-breakpoint
CREATE FUNCTION guard_tenant_module_operation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW IS DISTINCT FROM OLD THEN
    RAISE EXCEPTION 'Completed module operations are immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER tenant_module_operation_guard BEFORE UPDATE ON tenant_module_operations
FOR EACH ROW EXECUTE FUNCTION guard_tenant_module_operation();
--> statement-breakpoint
-- Preserve existing tenant business data and grants; register the deployed baseline only.
LOCK TABLE tenants IN SHARE ROW EXCLUSIVE MODE;
--> statement-breakpoint
INSERT INTO tenant_module_graphs (tenant_id, version, preset, manifest_hash)
SELECT id, 1, 'standard', 'b3a282d438c50702d7810de2fa5bc373686ab9c37ac20ef6f997a3ab9ca1a751' FROM tenants;
--> statement-breakpoint
INSERT INTO tenant_module_bindings
  (tenant_id, module_id, state, epoch, configuration_version, row_version, installed_version, contract_version, protected, dependencies)
SELECT t.id, m.id, 'enabled', 1, 1, 1, m.version, m."contractVersion", m.protected, m.dependencies
FROM tenants t CROSS JOIN jsonb_to_recordset('[{"id":"agent","version":"0.1.0","contractVersion":1,"protected":true,"dependencies":["identity","models"]},{"id":"collaboration","version":"0.1.0","contractVersion":1,"protected":false,"dependencies":["notifications","work"]},{"id":"feishu","version":"0.1.0","contractVersion":1,"protected":false,"dependencies":["notifications","work"]},{"id":"identity","version":"0.1.0","contractVersion":1,"protected":true,"dependencies":[]},{"id":"management","version":"0.1.0","contractVersion":1,"protected":false,"dependencies":["agent","collaboration","notifications","reports","work"]},{"id":"models","version":"0.1.0","contractVersion":1,"protected":true,"dependencies":[]},{"id":"notifications","version":"0.1.0","contractVersion":1,"protected":false,"dependencies":[]},{"id":"reports","version":"0.1.0","contractVersion":1,"protected":false,"dependencies":["feishu","notifications","work"]},{"id":"work","version":"0.1.0","contractVersion":1,"protected":false,"dependencies":["notifications"]}]'::jsonb)
  AS m(id text, version text, "contractVersion" integer, protected boolean, dependencies text[]);
--> statement-breakpoint
INSERT INTO tenant_module_operations
  (tenant_id, kind, source, manifest_hash, status, expected_version, before_version, after_version, changed_module_ids, changes)
SELECT tenant_id, 'provision', 'migration', 'b3a282d438c50702d7810de2fa5bc373686ab9c37ac20ef6f997a3ab9ca1a751', 'succeeded', 0, 0, 1,
  array_agg(module_id ORDER BY module_id),
  jsonb_agg(jsonb_build_object('moduleId', module_id, 'before', null, 'after', jsonb_build_object(
    'moduleId', module_id, 'state', state, 'epoch', epoch, 'configurationVersion', configuration_version,
    'rowVersion', row_version, 'installedVersion', installed_version, 'contractVersion', contract_version,
    'protected', protected, 'dependencies', dependencies, 'retiredAt', null)) ORDER BY module_id)
FROM tenant_module_bindings GROUP BY tenant_id;