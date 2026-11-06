-- M10 maintenance cutover: stop old API/Worker writers before applying.
-- Preserve resource IDs, authored content, hashes and external-operation evidence.
ALTER TABLE "threads" DROP CONSTRAINT "threads_object_unique";--> statement-breakpoint
ALTER TABLE "threads" DROP CONSTRAINT "threads_object_type";--> statement-breakpoint
ALTER TABLE "notification_deliveries" DROP CONSTRAINT "notification_delivery_object_type";--> statement-breakpoint
ALTER TABLE "notification_deliveries" DROP CONSTRAINT "notification_delivery_report_scope";--> statement-breakpoint
ALTER TABLE "notification_previews" DROP CONSTRAINT "notification_preview_object_type";--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_report_scope";--> statement-breakpoint
ALTER TABLE "threads" DROP CONSTRAINT "threads_tenant_id_project_id_projects_tenant_id_id_fk";
--> statement-breakpoint
ALTER TABLE "notification_deliveries" DROP CONSTRAINT "notification_deliveries_tenant_id_project_id_projects_tenant_id_id_fk";
--> statement-breakpoint
ALTER TABLE "notification_previews" DROP CONSTRAINT "notification_previews_tenant_id_project_id_projects_tenant_id_id_fk";
--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_tenant_id_project_id_projects_tenant_id_id_fk";
--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_tenant_id_issue_id_issues_tenant_id_id_fk";
--> statement-breakpoint
DROP INDEX "threads_project_idx";--> statement-breakpoint
ALTER TABLE "threads" ADD COLUMN "resource" jsonb;--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD COLUMN "source" jsonb;--> statement-breakpoint
ALTER TABLE "notification_previews" ADD COLUMN "source" jsonb;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "source" jsonb;--> statement-breakpoint
UPDATE threads SET resource = jsonb_build_object(
  'owner', 'work', 'type', 'issue', 'id', object_id, 'contractVersion', 1
);
--> statement-breakpoint
UPDATE notifications AS notification SET source = CASE
  WHEN report_event IS NOT NULL THEN jsonb_build_object(
    'resource', jsonb_build_object('owner', 'reports', 'type', CASE WHEN report_event->>'reportId' IS NOT NULL THEN 'report' ELSE 'team' END,
      'id', coalesce(report_event->>'reportId', report_event->>'teamId'), 'contractVersion', 1),
    'version', CASE WHEN jsonb_typeof(report_event->'revision') = 'number' THEN report_event->'revision' ELSE report_event->'policyVersion' END,
    'data', report_event)
  WHEN comment_id IS NOT NULL THEN jsonb_build_object(
    'resource', jsonb_build_object('owner', 'collaboration', 'type', 'comment', 'id', comment_id, 'contractVersion', 1),
    'version', (SELECT row_version FROM thread_comments WHERE tenant_id = notification.tenant_id AND id = notification.comment_id),
    'data', '{}'::jsonb)
  WHEN issue_id IS NOT NULL THEN jsonb_build_object(
    'resource', jsonb_build_object('owner', 'work', 'type', 'issue', 'id', issue_id, 'contractVersion', 1),
    'version', (SELECT row_version FROM issues WHERE tenant_id = notification.tenant_id AND id = notification.issue_id),
    'data', '{}'::jsonb)
  ELSE jsonb_build_object(
    'resource', jsonb_build_object('owner', 'work', 'type', 'project', 'id', project_id, 'contractVersion', 1),
    'version', NULL, 'data', '{}'::jsonb)
END;
--> statement-breakpoint
UPDATE notification_deliveries SET source = CASE
  WHEN report_event IS NOT NULL THEN jsonb_build_object(
    'resource', jsonb_build_object('owner', 'reports', 'type', CASE WHEN report_event->>'reportId' IS NOT NULL THEN 'report' ELSE 'team' END,
      'id', coalesce(report_event->>'reportId', report_event->>'teamId'), 'contractVersion', 1),
    'version', CASE WHEN jsonb_typeof(report_event->'revision') = 'number' THEN report_event->'revision' ELSE report_event->'policyVersion' END,
    'data', report_event)
  WHEN object_id IS NOT NULL THEN jsonb_build_object(
    'resource', jsonb_build_object('owner', CASE WHEN object_type = 'comment' THEN 'collaboration' ELSE 'work' END,
      'type', object_type, 'id', object_id, 'contractVersion', 1),
    'version', object_version, 'data', '{}'::jsonb)
  ELSE jsonb_build_object(
    'resource', jsonb_build_object('owner', 'work', 'type', 'project', 'id', project_id, 'contractVersion', 1),
    'version', NULL, 'data', '{}'::jsonb)
END;
--> statement-breakpoint
UPDATE notification_previews SET source = jsonb_build_object(
  'resource', jsonb_build_object('owner', CASE WHEN object_type = 'comment' THEN 'collaboration' ELSE 'work' END,
    'type', object_type, 'id', object_id, 'contractVersion', 1),
  'version', object_version, 'data', '{}'::jsonb
);
--> statement-breakpoint
ALTER TABLE "threads" ALTER COLUMN "resource" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "notification_deliveries" ALTER COLUMN "source" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "notification_previews" ALTER COLUMN "source" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "notifications" ALTER COLUMN "source" SET NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "threads_resource_unique" ON "threads" USING btree ("tenant_id",("resource"->>'owner'),("resource"->>'type'),("resource"->>'id'));--> statement-breakpoint
ALTER TABLE "threads" DROP COLUMN "project_id";--> statement-breakpoint
ALTER TABLE "threads" DROP COLUMN "object_type";--> statement-breakpoint
ALTER TABLE "threads" DROP COLUMN "object_id";--> statement-breakpoint
ALTER TABLE "notification_deliveries" DROP COLUMN "project_id";--> statement-breakpoint
ALTER TABLE "notification_deliveries" DROP COLUMN "report_event";--> statement-breakpoint
ALTER TABLE "notification_deliveries" DROP COLUMN "object_type";--> statement-breakpoint
ALTER TABLE "notification_deliveries" DROP COLUMN "object_id";--> statement-breakpoint
ALTER TABLE "notification_deliveries" DROP COLUMN "object_version";--> statement-breakpoint
ALTER TABLE "notification_previews" DROP COLUMN "project_id";--> statement-breakpoint
ALTER TABLE "notification_previews" DROP COLUMN "object_type";--> statement-breakpoint
ALTER TABLE "notification_previews" DROP COLUMN "object_id";--> statement-breakpoint
ALTER TABLE "notification_previews" DROP COLUMN "object_version";--> statement-breakpoint
ALTER TABLE "notifications" DROP COLUMN "project_id";--> statement-breakpoint
ALTER TABLE "notifications" DROP COLUMN "issue_id";--> statement-breakpoint
ALTER TABLE "notifications" DROP COLUMN "comment_id";--> statement-breakpoint
ALTER TABLE "notifications" DROP COLUMN "report_event";--> statement-breakpoint
ALTER TABLE "notifications" DROP COLUMN "object_path";--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_delivery_source_object" CHECK (jsonb_typeof("notification_deliveries"."source") = 'object');--> statement-breakpoint
ALTER TABLE "notification_previews" ADD CONSTRAINT "notification_preview_source_object" CHECK (jsonb_typeof("notification_previews"."source") = 'object');--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_source_object" CHECK (jsonb_typeof("notifications"."source") = 'object');
--> statement-breakpoint
-- Old confirmation hashes describe the removed source tuple; never reinterpret them.
UPDATE notification_previews SET status = 'cancelled' WHERE status = 'ready';
--> statement-breakpoint
CREATE OR REPLACE FUNCTION guard_external_notification_job_protocol() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.key = 'notification' AND NEW.contract_version < 3 THEN
    RAISE EXCEPTION 'Notification jobs require owner-qualified sources' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
UPDATE module_jobs
SET status = 'cancelled', reason = 'M10_RESOURCE_SOURCE_REQUIRED', fence = fence + 1,
  lease_token = NULL, lease_until = NULL, completed_at = clock_timestamp(), updated_at = clock_timestamp()
WHERE key = 'notification' AND contract_version < 3 AND status IN ('queued', 'running', 'retry_wait');
--> statement-breakpoint
UPDATE module_invocations AS invocation
SET status = 'invalidated', failure_code = 'M10_RESOURCE_SOURCE_REQUIRED', completed_at = clock_timestamp()
FROM module_jobs AS job
WHERE job.key = 'notification' AND job.contract_version < 3
  AND job.status = 'cancelled' AND job.reason = 'M10_RESOURCE_SOURCE_REQUIRED'
  AND invocation.id = job.current_invocation_id AND invocation.tenant_id = job.tenant_id
  AND invocation.status = 'active';
--> statement-breakpoint
-- All existing pending rows were produced by the old contract, including unbound rows.
-- accepted/unknown_external rows and their ExternalOperation records remain untouched.
UPDATE notification_deliveries
SET status = 'cancelled', error = 'M10_RESOURCE_SOURCE_REQUIRED', updated_at = clock_timestamp()
WHERE status = 'queued';
--> statement-breakpoint
UPDATE module_jobs
SET finalized_at = clock_timestamp()
WHERE key = 'notification' AND contract_version < 3 AND status = 'cancelled'
  AND reason = 'M10_RESOURCE_SOURCE_REQUIRED' AND finalized_at IS NULL;
--> statement-breakpoint
DO $$
BEGIN
  IF to_regclass('pgboss.job') IS NOT NULL THEN
    EXECUTE $cutover$
      UPDATE pgboss.job AS transport
      SET state = 'cancelled'::pgboss.job_state, completed_on = clock_timestamp()
      FROM module_jobs AS job
      WHERE job.key = 'notification' AND job.contract_version < 3
        AND job.status = 'cancelled' AND job.reason = 'M10_RESOURCE_SOURCE_REQUIRED'
        AND transport.name = job.queue_name AND transport.id = job.transport_id
        AND transport.state::text IN ('created','retry','active')
    $cutover$;
  END IF;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION guard_notification_source_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.source IS DISTINCT FROM OLD.source THEN
    RAISE EXCEPTION 'Notification source evidence is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER notification_source_identity_guard BEFORE UPDATE ON notifications
FOR EACH ROW EXECUTE FUNCTION guard_notification_source_identity();
--> statement-breakpoint
CREATE TRIGGER notification_delivery_source_identity_guard BEFORE UPDATE ON notification_deliveries
FOR EACH ROW EXECUTE FUNCTION guard_notification_source_identity();
--> statement-breakpoint
CREATE TRIGGER notification_preview_source_identity_guard BEFORE UPDATE ON notification_previews
FOR EACH ROW EXECUTE FUNCTION guard_notification_source_identity();
--> statement-breakpoint
CREATE FUNCTION guard_thread_resource_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.resource IS DISTINCT FROM OLD.resource THEN
    RAISE EXCEPTION 'Thread resource identity is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER thread_resource_identity_guard BEFORE UPDATE ON threads
FOR EACH ROW EXECUTE FUNCTION guard_thread_resource_identity();