-- Maintenance cutover: stop old API/Worker writers before applying this migration.
LOCK TABLE runs,agent_run_links,agent_sessions,agent_messages,agent_session_compactions,run_events,proposals IN ACCESS EXCLUSIVE MODE;
--> statement-breakpoint
ALTER TABLE "agent_run_links" DROP CONSTRAINT "agent_run_links_scope_version";--> statement-breakpoint
ALTER TABLE "runs" DROP CONSTRAINT "runs_tenant_id_project_id_projects_tenant_id_id_fk";
--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "scope" jsonb;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "scope_version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "target" jsonb;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "artifacts" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "capability_snapshot" jsonb;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "task" jsonb;--> statement-breakpoint
-- One-time cutover helpers are session-local, never runtime compatibility paths.
CREATE FUNCTION pg_temp.m04_scope(value jsonb, legacy_manager boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE kind text;
BEGIN
  IF value IS NULL OR jsonb_typeof(value) <> 'object' THEN
    RAISE EXCEPTION 'M04: assistant scope is not an object';
  END IF;
  kind := value->>'kind';
  IF kind = 'personal' THEN
    RETURN jsonb_build_object('owner','identity','type','personal','contractVersion',1,'data','{}'::jsonb);
  ELSIF kind = 'project' THEN
    IF value->>'projectId' IS NULL THEN RAISE EXCEPTION 'M04: project scope lacks projectId'; END IF;
    PERFORM (value->>'projectId')::uuid;
    IF value->>'issueId' IS NOT NULL THEN PERFORM (value->>'issueId')::uuid; END IF;
    RETURN jsonb_build_object('owner','work','type','project','contractVersion',1,'data',jsonb_build_object(
      'projectId',value->>'projectId','issueId',value->>'issueId','managerOnly',legacy_manager));
  ELSIF kind = 'reports' THEN
    IF value->>'teamId' IS NULL OR value->>'date' IS NULL
      OR value->>'reportKind' IS NULL OR value->>'reportKind' NOT IN ('daily','weekly','monthly') THEN
      RAISE EXCEPTION 'M04: report scope is incomplete';
    END IF;
    PERFORM (value->>'teamId')::uuid;
    PERFORM (value->>'date')::date;
    IF value->>'personId' IS NOT NULL THEN PERFORM (value->>'personId')::uuid; END IF;
    RETURN jsonb_build_object('owner','reports','type','team','contractVersion',1,'data',jsonb_build_object(
      'teamId',value->>'teamId','reportKind',value->>'reportKind','date',value->>'date','personId',value->>'personId'));
  END IF;
  RAISE EXCEPTION 'M04: unsupported legacy assistant scope kind %',kind;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION pg_temp.m04_refs(value jsonb)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE item jsonb; result jsonb := '[]'::jsonb;
BEGIN
  IF value IS NULL THEN RETURN result; END IF;
  IF jsonb_typeof(value) <> 'array' THEN RAISE EXCEPTION 'M04: source references are not an array'; END IF;
  FOR item IN SELECT * FROM jsonb_array_elements(value) LOOP
    IF item->>'kind' IS NULL OR item->>'kind' NOT IN ('project','issue') OR item->>'id' IS NULL
      OR item->>'version' IS NULL OR (item->>'version')::integer <= 0 THEN
      RAISE EXCEPTION 'M04: unsupported legacy source reference';
    END IF;
    PERFORM (item->>'id')::uuid;
    result := result || jsonb_build_array(jsonb_build_object(
      'owner','work','type',item->>'kind','id',item->>'id','contractVersion',1,
      'data',jsonb_build_object('version',(item->>'version')::integer)));
  END LOOP;
  RETURN result;
END;
$$;
--> statement-breakpoint
-- The old reverse proposal pointer had no FK. Never repair a contradictory
-- lineage by guessing a project from prompts or choosing a different proposal.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM runs r LEFT JOIN proposals p ON p.tenant_id=r.tenant_id AND p.id=r.proposal_id
    WHERE r.proposal_id IS NOT NULL AND (p.id IS NULL OR p.run_id IS DISTINCT FROM r.id
      OR p.project_id IS DISTINCT FROM r.project_id OR p.created_by IS DISTINCT FROM r.actor_id)
  ) OR EXISTS (
    SELECT 1 FROM proposals p JOIN runs r ON r.tenant_id=p.tenant_id AND r.id=p.run_id
    WHERE (r.proposal_id IS NOT NULL AND r.proposal_id<>p.id)
      OR r.project_id IS DISTINCT FROM p.project_id OR r.actor_id IS DISTINCT FROM p.created_by
  ) THEN
    RAISE EXCEPTION 'M04: inconsistent Run/proposal lineage; repair the explicit references before migration';
  END IF;
  IF EXISTS (
    SELECT 1 FROM agent_run_links l JOIN runs r ON r.tenant_id=l.tenant_id AND r.id=l.run_id
    JOIN agent_sessions s ON s.tenant_id=l.tenant_id AND s.id=l.session_id
    WHERE s.owner_id<>r.actor_id
  ) THEN
    RAISE EXCEPTION 'M04: Run/session actor mismatch';
  END IF;
END;
$$;
--> statement-breakpoint
-- Immutable execution scope comes from the link, NOT the mutable proposal target.
UPDATE runs r SET scope=pg_temp.m04_scope(l.scope), scope_version=l.scope_version
FROM agent_run_links l WHERE l.tenant_id=r.tenant_id AND l.run_id=r.id;
--> statement-breakpoint
UPDATE runs r SET scope=pg_temp.m04_scope(jsonb_build_object('kind','project','projectId',r.project_id),true)
WHERE r.scope IS NULL AND r.project_id IS NOT NULL;
--> statement-breakpoint
-- A no-link/null-project run remains NULL and is explicitly unavailable. It is
-- not converted into a personal scope merely because that would permit reading.
UPDATE runs SET target=jsonb_build_object('owner','work','type','project','id',project_id,'contractVersion',1)
WHERE project_id IS NOT NULL;
--> statement-breakpoint
UPDATE runs r SET artifacts=jsonb_build_array(jsonb_build_object(
  'owner','work','type','proposal','id',p.id,'contractVersion',1))
FROM proposals p WHERE p.tenant_id=r.tenant_id AND p.run_id=r.id;
--> statement-breakpoint
DO $$
DECLARE event record; source jsonb;
BEGIN
  FOR event IN SELECT type,payload FROM run_events
    WHERE type IN ('report_sources','assignment_sources','descendant_project_sources') LOOP
    IF event.type='report_sources' THEN
      IF jsonb_typeof(event.payload->'sources') IS DISTINCT FROM 'array' THEN
        RAISE EXCEPTION 'M04: malformed report source event';
      END IF;
      FOR source IN SELECT * FROM jsonb_array_elements(event.payload->'sources') LOOP
        IF source->>'id' IS NULL OR source->>'contentHash' IS NULL THEN
          RAISE EXCEPTION 'M04: report source lacks explicit identity or hash';
        END IF;
        PERFORM (source->>'id')::uuid;
      END LOOP;
    ELSE
      IF jsonb_typeof(event.payload->'projectIds') IS DISTINCT FROM 'array' THEN
        RAISE EXCEPTION 'M04: malformed Work source event';
      END IF;
      FOR source IN SELECT * FROM jsonb_array_elements(event.payload->'projectIds') LOOP
        IF jsonb_typeof(source)<>'string' THEN RAISE EXCEPTION 'M04: malformed Work source id'; END IF;
        PERFORM (source#>>'{}')::uuid;
      END LOOP;
    END IF;
  END LOOP;
END;
$$;
--> statement-breakpoint
-- Original events stay immutable audit evidence. Their new canonical source
-- events are the only records interpreted by current authorization code.
INSERT INTO run_events(tenant_id,run_id,type,payload,created_at)
SELECT e.tenant_id,e.run_id,'sources',jsonb_build_object(
  'sources',(SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'owner','reports','type','report','id',source->>'id','contractVersion',1,
    'data',jsonb_strip_nulls(jsonb_build_object(
      'contentHash',source->'contentHash','revision',source->'revision',
      'referenceIds',source->'referenceIds','legacyProjectId',source->'projectId')))), '[]'::jsonb)
    FROM jsonb_array_elements(e.payload->'sources') source)),e.created_at
FROM run_events e WHERE e.type='report_sources' ORDER BY e.id;
--> statement-breakpoint
INSERT INTO run_events(tenant_id,run_id,type,payload,created_at)
SELECT e.tenant_id,e.run_id,'sources',jsonb_build_object(
  'sources',(SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'owner','work','type','project','id',project_id,'contractVersion',1,
    'data',CASE WHEN e.type='assignment_sources' THEN '{"manager":true,"writable":true}'::jsonb ELSE '{}'::jsonb END)), '[]'::jsonb)
    FROM jsonb_array_elements(e.payload->'projectIds') project_id)),e.created_at
FROM run_events e WHERE e.type IN ('assignment_sources','descendant_project_sources') ORDER BY e.id;
--> statement-breakpoint
INSERT INTO run_events(tenant_id,run_id,type,payload,created_at)
SELECT l.tenant_id,l.run_id,'sources',jsonb_build_object('sources',pg_temp.m04_refs(l.scope->'references')),r.created_at
FROM agent_run_links l JOIN runs r ON r.tenant_id=l.tenant_id AND r.id=l.run_id
WHERE jsonb_array_length(COALESCE(l.scope->'references','[]'::jsonb))>0;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM run_events e JOIN runs r ON r.tenant_id=e.tenant_id AND r.id=e.run_id
    WHERE e.type='management_analysis' AND (
      jsonb_typeof(e.payload->'request') IS DISTINCT FROM 'object'
      OR e.payload->'request'->'actor'->>'tenantId' IS DISTINCT FROM r.tenant_id::text
      OR e.payload->'request'->'actor'->>'personId' IS DISTINCT FROM r.actor_id::text
      OR e.payload->'request'->>'projectId' IS DISTINCT FROM r.project_id::text
      OR r.scope->>'owner' IS DISTINCT FROM 'work'
      OR r.scope->>'type' IS DISTINCT FROM 'project'
      OR r.scope->'data'->>'projectId' IS DISTINCT FROM r.project_id::text)
  ) THEN RAISE EXCEPTION 'M04: invalid structured management analysis request'; END IF;
END;
$$;
--> statement-breakpoint
UPDATE runs r SET task=jsonb_build_object('owner','management','type','analysis','contractVersion',1,'data',e.payload->'request')
FROM run_events e WHERE e.tenant_id=r.tenant_id AND e.run_id=r.id AND e.type='management_analysis';
--> statement-breakpoint
UPDATE agent_sessions SET scope=pg_temp.m04_scope(scope);
--> statement-breakpoint
UPDATE runs SET scope=jsonb_set(scope,'{data,managerOnly}','true'::jsonb)
WHERE task->>'owner'='management' AND task->>'type'='analysis';
--> statement-breakpoint
UPDATE agent_sessions s SET scope=jsonb_set(s.scope,'{data,managerOnly}','true'::jsonb)
WHERE EXISTS (SELECT 1 FROM agent_run_links l JOIN runs r ON r.tenant_id=l.tenant_id AND r.id=l.run_id
  WHERE l.tenant_id=s.tenant_id AND l.session_id=s.id AND r.task->>'owner'='management' AND r.task->>'type'='analysis');
--> statement-breakpoint
INSERT INTO run_events(tenant_id,run_id,type,payload,created_at)
SELECT tenant_id,id,'sources',jsonb_build_object('sources',jsonb_build_array(jsonb_build_object(
  'owner','work','type','project','id',scope->'data'->>'projectId','contractVersion',1,
  'data',jsonb_build_object('manager',true)))),created_at
FROM runs WHERE task->>'owner'='management' AND task->>'type'='analysis';
--> statement-breakpoint
UPDATE agent_messages SET source_refs=pg_temp.m04_refs(source_refs);
--> statement-breakpoint
UPDATE agent_messages m SET source_refs=(
  SELECT COALESCE(jsonb_agg(ref ORDER BY ref::text),'[]'::jsonb) FROM (
    SELECT DISTINCT ref FROM (
      SELECT value ref FROM jsonb_array_elements(m.source_refs)
      UNION ALL
      SELECT value ref FROM run_events e CROSS JOIN LATERAL jsonb_array_elements(e.payload->'sources')
      WHERE e.tenant_id=m.tenant_id AND e.run_id=m.run_id AND e.type='sources'
    ) refs
  ) unique_refs
);
--> statement-breakpoint
UPDATE agent_session_compactions SET source_refs=pg_temp.m04_refs(source_refs);
--> statement-breakpoint
-- Include the original message/run provenance in old summaries as well. Source
-- denial skips the summary, not the preserved underlying conversation archive.
UPDATE agent_session_compactions c SET source_refs=(
  SELECT COALESCE(jsonb_agg(ref ORDER BY ref::text),'[]'::jsonb) FROM (
    SELECT DISTINCT ref FROM (
      SELECT value ref FROM jsonb_array_elements(c.source_refs)
      UNION ALL
      SELECT ref FROM agent_messages m
      JOIN agent_messages through_message ON through_message.tenant_id=c.tenant_id AND through_message.id=c.source_through_message_id
      CROSS JOIN LATERAL jsonb_array_elements(m.source_refs) ref
      WHERE m.tenant_id=c.tenant_id AND m.session_id=c.session_id AND m.created_at<=through_message.created_at
    ) refs
  ) unique_refs
);
--> statement-breakpoint
UPDATE run_events e SET payload=(e.payload-'proposalId')||jsonb_build_object('artifacts',r.artifacts,'migrationOriginal',e.payload)
FROM runs r WHERE e.tenant_id=r.tenant_id AND e.run_id=r.id AND e.type='completed' AND e.payload ? 'proposalId';
--> statement-breakpoint
-- Freeze the reviewed M04 tool/schema catalog for pre-cutover runs. Original
-- prompt snapshots are retained; migrated runs do not claim newly loaded skills.
UPDATE runs SET capability_snapshot='{"contractVersion":1,"origin":"migrated","tools":[{"owner":"work","name":"work_get_personal_summary","contractVersion":1,"action":"read_personal_summary","schemaHash":"71fc596a20f27da3dec80050e5d1f553eba34aea24c2853b853488a811e6b892"},{"owner":"work","name":"work_list_personal_work","contractVersion":1,"action":"list_personal_work","schemaHash":"ede797a0708b04c47f6e6360ba69f43dd2da4186f0e2e65c3d31a655685c0ee8"},{"owner":"reports","name":"reports_get_context","contractVersion":1,"action":"read_context","schemaHash":"71fc596a20f27da3dec80050e5d1f553eba34aea24c2853b853488a811e6b892"},{"owner":"reports","name":"reports_list_my_reports","contractVersion":1,"action":"list_personal_reports","schemaHash":"649f0db690bca26c2cf3f43ae553de74c668e9df334cee0cf77228ea8762716e"},{"owner":"reports","name":"reports_read_my_report","contractVersion":1,"action":"read_personal_report","schemaHash":"df60f52e3b63d427b99ee4da1986c2abb6531a16e80eb458a8354f8145647a4c"},{"owner":"reports","name":"reports_prepare_draft","contractVersion":1,"action":"prepare_draft","schemaHash":"d2484a113b86f5a1bf3e0cc5b74811e65578f64b52df65b47225d8f5bf3cf257"},{"owner":"reports","name":"reports_write_draft","contractVersion":1,"action":"write_draft","schemaHash":"40a09871651a467fd2038a6422a34e23d4c1594d8688252af48597ec43cbcba0"}],"skills":[]}'::jsonb
WHERE task IS NULL AND scope->>'owner'='identity' AND scope->>'type'='personal';
--> statement-breakpoint
UPDATE runs SET capability_snapshot='{"contractVersion":1,"origin":"migrated","tools":[{"owner":"work","name":"work_get_scoped_resource","contractVersion":1,"action":"read_scoped_resource","schemaHash":"71fc596a20f27da3dec80050e5d1f553eba34aea24c2853b853488a811e6b892"},{"owner":"work","name":"work_list_issues","contractVersion":1,"action":"list_project_issues","schemaHash":"39e12dc2d5892ab091c993c8c2747632c9134fb2332f579bd4d593356f983f1c"},{"owner":"work","name":"work_update_own_issue","contractVersion":1,"action":"update_own_issue","schemaHash":"d51c52891df9b29dc59f0c10a61d3ab1ede98f9a5927043cd24cc181e1d10b80"},{"owner":"work","name":"work_list_project_candidates","contractVersion":1,"action":"list_project_candidates","schemaHash":"437e853e8650c527741babb9cad61de568eaf94aba9b7f8205e64418492eee40"},{"owner":"work","name":"work_list_people","contractVersion":1,"action":"list_project_people","schemaHash":"71fc596a20f27da3dec80050e5d1f553eba34aea24c2853b853488a811e6b892"},{"owner":"work","name":"work_list_capacity","contractVersion":1,"action":"list_project_capacity","schemaHash":"bf5e3b82dc14c5862734ac50bed78940e28fc8160ea35b4b30578daff8fc965b"},{"owner":"work","name":"work_save_proposal","contractVersion":1,"action":"save_proposal","schemaHash":"360fb805c8d23c0fe1186c00ef6ea7149b37aac55eec9d8fa24a035a5314b132"},{"owner":"management","name":"management_create_intake_draft","contractVersion":1,"action":"create_intake_draft","schemaHash":"bd760d7db9f9e913f3b38ce882c3f17db7b7d1a2d9b0da821d991b53ed0cfb12"},{"owner":"management","name":"management_prepare_intake","contractVersion":1,"action":"prepare_intake","schemaHash":"e32d5f4aca6acc23160554a20c444519206fa3e1f004c29d37926e4bfceeebd9"},{"owner":"management","name":"management_compare_arrangements","contractVersion":1,"action":"compare_arrangements","schemaHash":"f880424dc95c699c4e8220884cb331dda085ad8db151df48207b87e134430a05"},{"owner":"management","name":"management_review_assistance","contractVersion":1,"action":"review_assistance","schemaHash":"a4a41aa48395e2abba13a48bed9a5cacb1cfb7dae4bec24ae04707651fadfa2f"},{"owner":"management","name":"management_report_to_actions","contractVersion":1,"action":"report_to_actions","schemaHash":"df60f52e3b63d427b99ee4da1986c2abb6531a16e80eb458a8354f8145647a4c"},{"owner":"management","name":"management_create_notification_preview","contractVersion":1,"action":"create_notification_preview","schemaHash":"dc54cde0da5b5acb4f06e848d04f10dc74d76cf98c2a6d517cd609d2f7814e4e"}],"skills":[]}'::jsonb
WHERE task IS NULL AND scope->>'owner'='work' AND scope->>'type'='project';
--> statement-breakpoint
UPDATE runs SET capability_snapshot='{"contractVersion":1,"origin":"migrated","tools":[{"owner":"work","name":"work_save_proposal","contractVersion":1,"action":"save_proposal","schemaHash":"360fb805c8d23c0fe1186c00ef6ea7149b37aac55eec9d8fa24a035a5314b132"},{"owner":"work","name":"work_list_assignment_projects","contractVersion":1,"action":"list_assignment_projects","schemaHash":"71fc596a20f27da3dec80050e5d1f553eba34aea24c2853b853488a811e6b892"},{"owner":"work","name":"work_get_assignment_context","contractVersion":1,"action":"read_assignment_context","schemaHash":"88452771979be986d4e1185ceb6179da0bb6162e4acda2d6f178a41cb87d631c"},{"owner":"reports","name":"reports_get_team_context","contractVersion":1,"action":"read_team_context","schemaHash":"71fc596a20f27da3dec80050e5d1f553eba34aea24c2853b853488a811e6b892"},{"owner":"reports","name":"reports_list_team_reports","contractVersion":1,"action":"list_team_reports","schemaHash":"6ab77e3faf6a9f50f91c5b7db907c178a447c510d1a9c5416db0046ca75f8b97"},{"owner":"reports","name":"reports_read_team_report","contractVersion":1,"action":"read_team_report","schemaHash":"df60f52e3b63d427b99ee4da1986c2abb6531a16e80eb458a8354f8145647a4c"}],"skills":[]}'::jsonb
WHERE task IS NULL AND scope->>'owner'='reports' AND scope->>'type'='team';
--> statement-breakpoint
UPDATE runs SET capability_snapshot='{"contractVersion":1,"origin":"migrated","tools":[],"skills":[]}'::jsonb WHERE task IS NOT NULL;
--> statement-breakpoint
ALTER TABLE "agent_run_links" DROP COLUMN "scope";--> statement-breakpoint
ALTER TABLE "agent_run_links" DROP COLUMN "scope_version";--> statement-breakpoint
ALTER TABLE "runs" DROP COLUMN "project_id";--> statement-breakpoint
ALTER TABLE "runs" DROP COLUMN "proposal_id";--> statement-breakpoint
CREATE INDEX "runs_target_idx" ON "runs" USING gin ("target");--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_scope_version" CHECK ("runs"."scope_version" > 0);--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_scope_object" CHECK ("runs"."scope" is null or jsonb_typeof("runs"."scope") = 'object');--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_target_object" CHECK ("runs"."target" is null or jsonb_typeof("runs"."target") = 'object');--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_artifacts_array" CHECK (jsonb_typeof("runs"."artifacts") = 'array');