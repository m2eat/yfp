CREATE TABLE "report_feishu_checks" (
	"tenant_id" uuid NOT NULL,
	"team_id" uuid NOT NULL,
	"tested_by" uuid NOT NULL,
	"tested_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "report_feishu_checks_tenant_id_team_id_pk" PRIMARY KEY("tenant_id","team_id")
);
--> statement-breakpoint
CREATE TABLE "report_team_policies" (
	"tenant_id" uuid NOT NULL,
	"team_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"effective_from" date NOT NULL,
	"member_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"manager_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"rules" jsonb NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "report_team_policies_tenant_id_team_id_version_pk" PRIMARY KEY("tenant_id","team_id","version"),
	CONSTRAINT "report_team_policies_tenant_id_team_id_effective_from_unique" UNIQUE("tenant_id","team_id","effective_from"),
	CONSTRAINT "report_team_policies_version" CHECK ("report_team_policies"."version" > 0)
);
--> statement-breakpoint
ALTER TABLE "reports" DROP CONSTRAINT "reports_subject";--> statement-breakpoint
ALTER TABLE "reports" DROP CONSTRAINT "reports_scope";--> statement-breakpoint
ALTER TABLE "teams" DROP CONSTRAINT "teams_tenant_id_report_owner_id_people_tenant_id_id_fk";--> statement-breakpoint
DROP INDEX "reports_summary_period_unique";--> statement-breakpoint
DROP INDEX "reports_scope_period_idx";--> statement-breakpoint
DROP INDEX "reports_personal_period_unique";--> statement-breakpoint
ALTER TABLE "notification_deliveries" ALTER COLUMN "project_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "notifications" ALTER COLUMN "project_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD COLUMN "report_event" jsonb;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "report_event" jsonb;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "object_path" text;--> statement-breakpoint
ALTER TABLE "reports" ADD COLUMN "legacy_draft" jsonb;--> statement-breakpoint

-- Preserve raw drafts before marking rows as legacy, and never rewrite confirmed
-- content or content_hash: legacy_content is a byte-semantic preservation copy.
UPDATE "reports" SET "legacy_draft" = "draft" WHERE NOT "legacy" AND "draft" IS NOT NULL;--> statement-breakpoint
UPDATE "reports" SET "legacy" = true WHERE NOT "legacy";--> statement-breakpoint
UPDATE "report_revisions" AS revision
SET "legacy_content" = revision."content", "legacy_content_hash" = revision."content_hash"
FROM "reports" AS report
WHERE revision."tenant_id" = report."tenant_id"
  AND revision."report_id" = report."id"
  AND revision."legacy_content" IS NULL;--> statement-breakpoint

-- A former explicit owner becomes an explicit reader/manager, but the seeded
-- schedule remains disabled and never starts reminders automatically.
INSERT INTO "report_team_policies" (
  "tenant_id", "team_id", "version", "effective_from", "member_ids", "manager_ids", "rules", "created_by"
)
SELECT
  team."tenant_id",
  team."id",
  1,
  (now() AT TIME ZONE tenant."timezone")::date,
  COALESCE(
    ARRAY(
      SELECT DISTINCT membership."person_id"
      FROM "projects" AS project
      INNER JOIN "memberships" AS membership
        ON membership."tenant_id" = project."tenant_id" AND membership."project_id" = project."id"
      INNER JOIN "people" AS person
        ON person."tenant_id" = membership."tenant_id" AND person."id" = membership."person_id"
      WHERE project."tenant_id" = team."tenant_id"
        AND project."team_id" = team."id"
        AND person."active" = true
        AND (membership."valid_until" IS NULL OR membership."valid_until" > now())
      ORDER BY membership."person_id"
    ),
    '{}'::uuid[]
  ),
  ARRAY[team."report_owner_id"],
  '{"workdays":[1,2,3,4,5],"skipDates":[],"extraDates":[],"daily":{"enabled":false,"deadlineTime":"18:00","reminderMinutes":null},"weekly":{"enabled":false,"deadlineTime":"18:00","reminderMinutes":null,"weekday":5},"monthly":{"enabled":false,"deadlineTime":"18:00","reminderMinutes":null,"day":"last_workday"},"exemptions":[],"notifyOnSubmit":false,"managerDigest":false,"feishuEnabled":false}'::jsonb,
  team."report_owner_id"
FROM "teams" AS team
INNER JOIN "tenants" AS tenant ON tenant."id" = team."tenant_id"
WHERE team."report_owner_id" IS NOT NULL;--> statement-breakpoint

-- A personal, unsubmitted draft keeps its original report ID and becomes an
-- editable flat draft. Any duplicate is retained as a private legacy archive.
-- Scoped drafts remain inaccessible legacy archives, preventing their former
-- audience and source metadata from entering the new personal-report surface.
UPDATE "reports" AS report
SET
  "legacy" = false,
  "legacy_project_id" = NULL,
  "draft" = jsonb_build_object(
    'sections', jsonb_build_object(
      'progress', COALESCE((SELECT string_agg(concat('【', COALESCE(block.value->>'projectName', '项目 ' || COALESCE(block.value->>'projectId', '未关联项目')), '】', E'\n', COALESCE(block.value->'sections'->>'progress', '')), E'\n\n' ORDER BY block.ordinality) FROM jsonb_array_elements(COALESCE(report."draft"->'blocks', '[]'::jsonb)) WITH ORDINALITY AS block(value, ordinality)), ''),
      'outcomes', COALESCE((SELECT string_agg(concat('【', COALESCE(block.value->>'projectName', '项目 ' || COALESCE(block.value->>'projectId', '未关联项目')), '】', E'\n', COALESCE(block.value->'sections'->>'outcomes', '')), E'\n\n' ORDER BY block.ordinality) FROM jsonb_array_elements(COALESCE(report."draft"->'blocks', '[]'::jsonb)) WITH ORDINALITY AS block(value, ordinality)), ''),
      'blockers', COALESCE((SELECT string_agg(concat('【', COALESCE(block.value->>'projectName', '项目 ' || COALESCE(block.value->>'projectId', '未关联项目')), '】', E'\n', COALESCE(block.value->'sections'->>'blockers', '')), E'\n\n' ORDER BY block.ordinality) FROM jsonb_array_elements(COALESCE(report."draft"->'blocks', '[]'::jsonb)) WITH ORDINALITY AS block(value, ordinality)), ''),
      'next', COALESCE((SELECT string_agg(concat('【', COALESCE(block.value->>'projectName', '项目 ' || COALESCE(block.value->>'projectId', '未关联项目')), '】', E'\n', COALESCE(block.value->'sections'->>'next', '')), E'\n\n' ORDER BY block.ordinality) FROM jsonb_array_elements(COALESCE(report."draft"->'blocks', '[]'::jsonb)) WITH ORDINALITY AS block(value, ordinality)), ''),
      'changes', COALESCE((SELECT string_agg(concat('【', COALESCE(block.value->>'projectName', '项目 ' || COALESCE(block.value->>'projectId', '未关联项目')), '】', E'\n', COALESCE(block.value->'sections'->>'changes', '')), E'\n\n' ORDER BY block.ordinality) FROM jsonb_array_elements(COALESCE(report."draft"->'blocks', '[]'::jsonb)) WITH ORDINALITY AS block(value, ordinality)), '')
    ),
    'projectIds', COALESCE((
      SELECT jsonb_agg(safe_project."id" ORDER BY safe_project."id")
      FROM (
        SELECT DISTINCT project."id"
        FROM jsonb_array_elements(COALESCE(report."draft"->'blocks', '[]'::jsonb)) AS block(value)
        INNER JOIN "projects" AS project
          ON project."tenant_id" = report."tenant_id" AND block.value->>'projectId' = project."id"::text
        INNER JOIN "memberships" AS membership
          ON membership."tenant_id" = project."tenant_id" AND membership."project_id" = project."id"
        WHERE membership."person_id" = report."author_id"
          AND (membership."valid_until" IS NULL OR membership."valid_until" > now())
      ) AS safe_project
    ), '[]'::jsonb),
    'references', COALESCE((
      SELECT jsonb_agg(safe_reference.reference ORDER BY safe_reference.issue_id)
      FROM (
        SELECT DISTINCT ON (issue."id")
          issue."id" AS issue_id,
          jsonb_build_object(
            'id', issue."id",
            'kind', 'task',
            'title', issue."title",
            'url', NULL,
            'issueId', issue."id",
            'projectId', issue."project_id",
            'sourceVersion', issue."row_version",
            'summary', issue."title",
            'available', true
          ) AS reference
        FROM jsonb_array_elements(COALESCE(report."draft"->'blocks', '[]'::jsonb)) AS block(value)
        CROSS JOIN LATERAL jsonb_array_elements(COALESCE(block.value->'evidence', '[]'::jsonb)) AS evidence(value)
        INNER JOIN "issues" AS issue
          ON issue."tenant_id" = report."tenant_id" AND evidence.value->>'sourceId' = issue."id"::text
        INNER JOIN "memberships" AS membership
          ON membership."tenant_id" = issue."tenant_id" AND membership."project_id" = issue."project_id"
        WHERE evidence.value->>'kind' = 'issue'
          AND membership."person_id" = report."author_id"
          AND (membership."valid_until" IS NULL OR membership."valid_until" > now())
        ORDER BY issue."id"
      ) AS safe_reference
    ), '[]'::jsonb),
    'asOf', report."updated_at"::text,
    'notes', '[]'::jsonb
  )
WHERE report."legacy" = true
  AND report."legacy_draft" IS NOT NULL
  AND report."subject" = 'personal'
  AND report."status" = 'draft'
  AND report."current_revision" = 0
  AND report."draft" IS NOT NULL
  AND NOT EXISTS (
    SELECT 1
    FROM "reports" AS newer
    WHERE newer."legacy" = true
      AND newer."legacy_draft" IS NOT NULL
      AND newer."subject" = 'personal'
      AND newer."status" = 'draft'
      AND newer."current_revision" = 0
      AND newer."draft" IS NOT NULL
      AND newer."tenant_id" = report."tenant_id"
      AND newer."author_id" = report."author_id"
      AND newer."kind" = report."kind"
      AND newer."period_start" = report."period_start"
      AND (newer."updated_at", newer."id") > (report."updated_at", report."id")
  );--> statement-breakpoint
UPDATE "reports"
SET "draft" = NULL, "draft_reason" = NULL
WHERE "legacy" = true AND "legacy_draft" IS NOT NULL AND "current_revision" > 0 AND "draft" IS NOT NULL;--> statement-breakpoint

ALTER TABLE "report_feishu_checks" ADD CONSTRAINT "report_feishu_checks_tenant_id_team_id_teams_tenant_id_id_fk" FOREIGN KEY ("tenant_id","team_id") REFERENCES "public"."teams"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_feishu_checks" ADD CONSTRAINT "report_feishu_checks_tenant_id_tested_by_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","tested_by") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_team_policies" ADD CONSTRAINT "report_team_policies_tenant_id_team_id_teams_tenant_id_id_fk" FOREIGN KEY ("tenant_id","team_id") REFERENCES "public"."teams"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_team_policies" ADD CONSTRAINT "report_team_policies_tenant_id_created_by_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","created_by") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "report_team_policies_effective_idx" ON "report_team_policies" USING btree ("tenant_id","team_id","effective_from");--> statement-breakpoint
CREATE INDEX "reports_period_idx" ON "reports" USING btree ("tenant_id","kind","period_start","status");--> statement-breakpoint
CREATE UNIQUE INDEX "reports_personal_period_unique" ON "reports" USING btree ("tenant_id","author_id","kind","period_start") WHERE not "reports"."legacy";--> statement-breakpoint
ALTER TABLE "reports" DROP COLUMN "subject";--> statement-breakpoint
ALTER TABLE "reports" DROP COLUMN "scope_id";--> statement-breakpoint
ALTER TABLE "reports" DROP COLUMN "include_descendants";--> statement-breakpoint
ALTER TABLE "teams" DROP COLUMN "report_owner_id";--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_delivery_report_scope" CHECK (("notification_deliveries"."report_event" is null and "notification_deliveries"."project_id" is not null) or ("notification_deliveries"."report_event" is not null and "notification_deliveries"."project_id" is null and "notification_deliveries"."object_type" is null and "notification_deliveries"."object_id" is null and "notification_deliveries"."object_version" is null and "notification_deliveries"."source_attachment_id" is null and "notification_deliveries"."action" is null and "notification_deliveries"."target_type" = 'person' and "notification_deliveries"."target_person_id" is not null and "notification_deliveries"."binding_id" is null));--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_report_scope" CHECK (("notifications"."report_event" is null and "notifications"."project_id" is not null) or ("notifications"."report_event" is not null and "notifications"."project_id" is null and "notifications"."issue_id" is null and "notifications"."comment_id" is null));
