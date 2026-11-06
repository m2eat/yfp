-- M11 maintenance cutover: stop old API/Worker writers before applying.
-- Migrate only the built-in legacy dependency set, preserving lifecycle states.
DO $$
DECLARE
  binding tenant_module_bindings%ROWTYPE;
  graph tenant_module_graphs%ROWTYPE;
  before_snapshot jsonb;
  after_snapshot jsonb;
BEGIN
  FOR binding IN SELECT * FROM tenant_module_bindings
    WHERE module_id = 'management' AND installed_version = '0.1.0' AND contract_version = 1
      AND cardinality(dependencies) = 5
      AND dependencies @> ARRAY['work','reports','collaboration','agent','notifications']::text[]
    FOR UPDATE
  LOOP
    SELECT * INTO STRICT graph FROM tenant_module_graphs WHERE tenant_id = binding.tenant_id FOR UPDATE;
    before_snapshot := jsonb_build_object(
      'moduleId', binding.module_id, 'state', binding.state, 'epoch', binding.epoch,
      'configurationVersion', binding.configuration_version, 'rowVersion', binding.row_version,
      'installedVersion', binding.installed_version, 'contractVersion', binding.contract_version,
      'protected', binding.protected, 'dependencies', binding.dependencies, 'retiredAt', binding.retired_at
    );
    UPDATE tenant_module_bindings SET dependencies = ARRAY['agent','identity','notifications']::text[],
      epoch = epoch + 1, configuration_version = configuration_version + 1,
      row_version = row_version + 1, updated_at = clock_timestamp()
    WHERE tenant_id = binding.tenant_id AND module_id = binding.module_id;
    after_snapshot := before_snapshot || jsonb_build_object(
      'dependencies', ARRAY['agent','identity','notifications']::text[],
      'epoch', binding.epoch + 1, 'configurationVersion', binding.configuration_version + 1,
      'rowVersion', binding.row_version + 1
    );
    -- manifest_hash remains the last provisioned deployment evidence. Ordinary
    -- control-plane synchronization records the newly deployed manifest separately.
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
    UPDATE module_jobs SET status = 'cancelled', reason = 'M11_MANAGEMENT_CONTRIBUTION_REQUIRED',
      fence = fence + 1, lease_token = NULL, lease_until = NULL,
      completed_at = clock_timestamp(), updated_at = clock_timestamp()
    WHERE tenant_id = binding.tenant_id AND 'management' = ANY(required_module_ids)
      AND status IN ('queued','running','retry_wait');
    UPDATE module_invocations SET status = 'invalidated',
      failure_code = 'M11_MANAGEMENT_CONTRIBUTION_REQUIRED', completed_at = clock_timestamp()
    WHERE tenant_id = binding.tenant_id AND 'management' = ANY(used_module_ids) AND status = 'active';
  END LOOP;
END;
$$;
--> statement-breakpoint
-- Owner finalizers retain responsibility. Never fabricate a business outcome.
DO $$
BEGIN
  IF to_regclass('pgboss.job') IS NOT NULL THEN
    EXECUTE $cutover$
      UPDATE pgboss.job AS transport
      SET state = 'cancelled'::pgboss.job_state, completed_on = clock_timestamp()
      FROM module_jobs AS job
      WHERE job.status = 'cancelled' AND job.reason = 'M11_MANAGEMENT_CONTRIBUTION_REQUIRED'
        AND transport.name = job.queue_name AND transport.id = job.transport_id
        AND transport.state::text IN ('created','retry','active')
    $cutover$;
  END IF;
END;
$$;
