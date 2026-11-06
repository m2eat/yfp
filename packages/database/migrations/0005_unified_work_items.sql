DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM requirements AS requirement
    INNER JOIN issues AS issue ON issue.id = requirement.id
  ) THEN
    RAISE EXCEPTION 'Cannot migrate requirements: a requirement UUID already exists in issues';
  END IF;
  IF EXISTS (SELECT 1 FROM notifications WHERE issue_id IS NOT NULL AND requirement_id IS NOT NULL) THEN
    RAISE EXCEPTION 'Cannot migrate notifications: one notification references both an issue and a requirement';
  END IF;
  IF EXISTS (
    SELECT 1 FROM agent_sessions
    WHERE nullif(scope ->> 'issueId', '') IS NOT NULL
      AND nullif(scope ->> 'requirementId', '') IS NOT NULL
      AND scope ->> 'issueId' <> scope ->> 'requirementId'
  ) OR EXISTS (
    SELECT 1 FROM agent_run_links
    WHERE nullif(scope ->> 'issueId', '') IS NOT NULL
      AND nullif(scope ->> 'requirementId', '') IS NOT NULL
      AND scope ->> 'issueId' <> scope ->> 'requirementId'
  ) THEN
    RAISE EXCEPTION 'Cannot migrate Agent scope: a scope references distinct issue and requirement IDs';
  END IF;
END $$;--> statement-breakpoint
ALTER TABLE "issues" DROP CONSTRAINT "issue_kind";--> statement-breakpoint
UPDATE "issues" SET "kind" = 'issue' WHERE "kind" IN ('task', 'bug', 'technical');--> statement-breakpoint
ALTER TABLE "issues" ALTER COLUMN "kind" SET DEFAULT 'feature';--> statement-breakpoint
ALTER TABLE "issues" ADD COLUMN "owner_id" uuid;--> statement-breakpoint
ALTER TABLE "issues" ADD COLUMN "updated_at" timestamp with time zone;--> statement-breakpoint
UPDATE "issues" SET "updated_at" = "created_at" WHERE "updated_at" IS NULL;--> statement-breakpoint
ALTER TABLE "issues" ALTER COLUMN "updated_at" SET DEFAULT now();--> statement-breakpoint
ALTER TABLE "issues" ALTER COLUMN "updated_at" SET NOT NULL;--> statement-breakpoint
INSERT INTO "issues" (
  "id", "tenant_id", "project_id", "team_id", "title", "body", "acceptance", "owner_id",
  "priority", "kind", "estimate_hours", "status", "row_version", "created_at", "updated_at"
)
SELECT
  requirement."id", requirement."tenant_id", requirement."project_id", project."team_id", requirement."title", requirement."body", requirement."acceptance", requirement."owner_id",
  'normal', 'feature', NULL,
  CASE requirement."status"
    WHEN 'active' THEN 'active'
    WHEN 'acceptance' THEN 'review'
    WHEN 'done' THEN 'done'
    WHEN 'cancelled' THEN 'cancelled'
    WHEN 'approved' THEN 'backlog'
    ELSE 'triage'
  END,
  requirement."row_version", requirement."created_at", requirement."updated_at"
FROM "requirements" AS requirement
INNER JOIN "projects" AS project ON project."tenant_id" = requirement."tenant_id" AND project."id" = requirement."project_id";--> statement-breakpoint
ALTER TABLE "requirement_versions" DROP CONSTRAINT "requirement_versions_tenant_id_requirement_id_requirements_tenant_id_id_fk";--> statement-breakpoint
ALTER TABLE "requirement_versions" RENAME TO "issue_feature_histories";--> statement-breakpoint
ALTER TABLE "issue_feature_histories" RENAME COLUMN "requirement_id" TO "issue_id";--> statement-breakpoint
ALTER TABLE "issue_feature_histories" ADD COLUMN "was_current" boolean DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE "issue_feature_histories" AS history
SET "was_current" = true
FROM "requirements" AS requirement
WHERE requirement."tenant_id" = history."tenant_id" AND requirement."current_version_id" = history."id";--> statement-breakpoint
ALTER TABLE "issue_feature_histories" RENAME CONSTRAINT "requirement_versions_tenant_id_id_unique" TO "issue_feature_histories_tenant_id_id_unique";--> statement-breakpoint
ALTER TABLE "issue_feature_histories" RENAME CONSTRAINT "requirement_versions_tenant_id_requirement_id_version_unique" TO "issue_feature_histories_tenant_id_issue_id_version_unique";--> statement-breakpoint
ALTER TABLE "issue_feature_histories" RENAME CONSTRAINT "requirement_versions_tenant_id_created_by_people_tenant_id_id_fk" TO "issue_feature_histories_tenant_id_created_by_people_tenant_id_id_fk";--> statement-breakpoint
ALTER TABLE "issue_feature_histories" RENAME CONSTRAINT "requirement_versions_tenant_id_approved_by_people_tenant_id_id_fk" TO "issue_feature_histories_tenant_id_approved_by_people_tenant_id_id_fk";--> statement-breakpoint
ALTER TABLE "issue_requirement_links" DROP CONSTRAINT "issue_requirement_links_tenant_id_issue_id_issues_tenant_id_id_fk";--> statement-breakpoint
ALTER TABLE "issue_requirement_links" DROP CONSTRAINT "issue_requirement_links_tenant_id_requirement_id_requirements_tenant_id_id_fk";--> statement-breakpoint
ALTER TABLE "issue_requirement_links" DROP CONSTRAINT "issue_requirement_links_tenant_id_requirement_version_id_requirement_versions_tenant_id_id_fk";--> statement-breakpoint
ALTER TABLE "issue_requirement_links" RENAME TO "issue_feature_history_links";--> statement-breakpoint
ALTER TABLE "issue_feature_history_links" RENAME COLUMN "requirement_id" TO "feature_issue_id";--> statement-breakpoint
ALTER TABLE "issue_feature_history_links" RENAME COLUMN "requirement_version_id" TO "feature_history_id";--> statement-breakpoint
ALTER TABLE "issue_feature_history_links" RENAME CONSTRAINT "issue_requirement_links_tenant_id_issue_id_requirement_version_id_pk" TO "issue_feature_history_links_tenant_id_issue_id_feature_history_id_pk";--> statement-breakpoint
ALTER INDEX "issue_requirement_requirement_idx" RENAME TO "issue_feature_history_feature_idx";--> statement-breakpoint
INSERT INTO "issue_dependencies" ("tenant_id", "issue_id", "depends_on_issue_id", "kind")
SELECT "tenant_id", "issue_id", "feature_issue_id", 'relates'
FROM "issue_feature_history_links"
ON CONFLICT ("tenant_id", "issue_id", "depends_on_issue_id") DO NOTHING;--> statement-breakpoint
UPDATE "threads" SET "object_type" = 'issue' WHERE "object_type" = 'requirement';--> statement-breakpoint
UPDATE "thread_comments"
SET "content" = replace("content"::text, '"objectType": "requirement"', '"objectType": "issue"')::jsonb
WHERE "content"::text LIKE '%"objectType": "requirement"%';--> statement-breakpoint
UPDATE "thread_comment_revisions"
SET "content" = replace("content"::text, '"objectType": "requirement"', '"objectType": "issue"')::jsonb
WHERE "content"::text LIKE '%"objectType": "requirement"%';--> statement-breakpoint
ALTER TABLE "threads" DROP CONSTRAINT "threads_object_type";--> statement-breakpoint
ALTER TABLE "threads" ADD CONSTRAINT "threads_object_type" CHECK ("threads"."object_type" in ('issue'));--> statement-breakpoint
UPDATE "notification_previews" SET "object_type" = 'issue' WHERE "object_type" = 'requirement';--> statement-breakpoint
UPDATE "notification_deliveries" SET "object_type" = 'issue' WHERE "object_type" = 'requirement';--> statement-breakpoint
ALTER TABLE "notification_previews" DROP CONSTRAINT "notification_preview_object_type";--> statement-breakpoint
ALTER TABLE "notification_previews" ADD CONSTRAINT "notification_preview_object_type" CHECK ("notification_previews"."object_type" in ('issue','comment'));--> statement-breakpoint
ALTER TABLE "notification_deliveries" DROP CONSTRAINT "notification_delivery_object_type";--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_delivery_object_type" CHECK ("notification_deliveries"."object_type" is null or "notification_deliveries"."object_type" in ('issue','comment'));--> statement-breakpoint
UPDATE "notifications" SET "issue_id" = "requirement_id" WHERE "requirement_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_tenant_id_requirement_id_requirements_tenant_id_id_fk";--> statement-breakpoint
ALTER TABLE "notifications" DROP COLUMN "requirement_id";--> statement-breakpoint
UPDATE "agent_sessions"
SET "scope" = CASE
  WHEN nullif("scope" ->> 'requirementId', '') IS NULL THEN "scope" - 'requirementId'
  ELSE jsonb_set("scope" - 'requirementId', '{issueId}', "scope" -> 'requirementId', true)
END
WHERE "scope" ? 'requirementId';--> statement-breakpoint
UPDATE "agent_run_links"
SET "scope" = CASE
  WHEN nullif("scope" ->> 'requirementId', '') IS NULL THEN "scope" - 'requirementId'
  ELSE jsonb_set("scope" - 'requirementId', '{issueId}', "scope" -> 'requirementId', true)
END
WHERE "scope" ? 'requirementId';--> statement-breakpoint
UPDATE "agent_sessions" AS session
SET "scope" = jsonb_set(session."scope", '{references}', transformed."references", true)
FROM (
  SELECT
    "id",
    jsonb_agg(
      CASE WHEN reference."value" ->> 'kind' = 'requirement'
        THEN jsonb_set(reference."value", '{kind}', '"issue"'::jsonb)
        ELSE reference."value"
      END
      ORDER BY reference."ordinality"
    ) AS "references"
  FROM "agent_sessions"
  CROSS JOIN LATERAL jsonb_array_elements("scope" -> 'references') WITH ORDINALITY AS reference("value", "ordinality")
  WHERE "scope" @> '{"references":[{"kind":"requirement"}]}'::jsonb
  GROUP BY "id"
) AS transformed
WHERE session."id" = transformed."id";--> statement-breakpoint
UPDATE "agent_run_links" AS link
SET "scope" = jsonb_set(link."scope", '{references}', transformed."references", true)
FROM (
  SELECT
    "tenant_id",
    "run_id",
    jsonb_agg(
      CASE WHEN reference."value" ->> 'kind' = 'requirement'
        THEN jsonb_set(reference."value", '{kind}', '"issue"'::jsonb)
        ELSE reference."value"
      END
      ORDER BY reference."ordinality"
    ) AS "references"
  FROM "agent_run_links"
  CROSS JOIN LATERAL jsonb_array_elements("scope" -> 'references') WITH ORDINALITY AS reference("value", "ordinality")
  WHERE "scope" @> '{"references":[{"kind":"requirement"}]}'::jsonb
  GROUP BY "tenant_id", "run_id"
) AS transformed
WHERE link."tenant_id" = transformed."tenant_id" AND link."run_id" = transformed."run_id";--> statement-breakpoint
UPDATE "agent_messages" AS message
SET "source_refs" = transformed."source_refs"
FROM (
  SELECT
    "id",
    jsonb_agg(
      CASE WHEN reference."value" ->> 'kind' = 'requirement'
        THEN jsonb_set(reference."value", '{kind}', '"issue"'::jsonb)
        ELSE reference."value"
      END
      ORDER BY reference."ordinality"
    ) AS "source_refs"
  FROM "agent_messages"
  CROSS JOIN LATERAL jsonb_array_elements("source_refs") WITH ORDINALITY AS reference("value", "ordinality")
  GROUP BY "id"
) AS transformed
WHERE message."id" = transformed."id" AND message."source_refs" @> '[{"kind":"requirement"}]'::jsonb;--> statement-breakpoint
ALTER TABLE "issue_feature_histories" ADD CONSTRAINT "issue_feature_histories_tenant_id_issue_id_issues_tenant_id_id_fk" FOREIGN KEY ("tenant_id", "issue_id") REFERENCES "public"."issues"("tenant_id", "id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_feature_history_links" ADD CONSTRAINT "issue_feature_history_links_tenant_id_issue_id_issues_tenant_id_id_fk" FOREIGN KEY ("tenant_id", "issue_id") REFERENCES "public"."issues"("tenant_id", "id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_feature_history_links" ADD CONSTRAINT "issue_feature_history_links_tenant_id_feature_issue_id_issues_tenant_id_id_fk" FOREIGN KEY ("tenant_id", "feature_issue_id") REFERENCES "public"."issues"("tenant_id", "id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_feature_history_links" ADD CONSTRAINT "issue_feature_history_links_tenant_id_feature_history_id_issue_feature_histories_tenant_id_id_fk" FOREIGN KEY ("tenant_id", "feature_history_id") REFERENCES "public"."issue_feature_histories"("tenant_id", "id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issues" ADD CONSTRAINT "issues_tenant_id_owner_id_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id", "owner_id") REFERENCES "public"."people"("tenant_id", "id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issues" ADD CONSTRAINT "issue_kind" CHECK ("issues"."kind" in ('feature','issue'));--> statement-breakpoint
DROP TABLE "requirements";