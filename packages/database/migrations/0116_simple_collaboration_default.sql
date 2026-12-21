ALTER TABLE "issues" ALTER COLUMN "workflow" SET DEFAULT '{"preset":"simple","contractVersion":1,"scenarioVersion":1}'::jsonb;--> statement-breakpoint
ALTER TABLE "projects" ALTER COLUMN "scenario" SET DEFAULT '{"version":1,"preset":"simple","defaultView":"board","visibleFields":["priority","targetDate"],"enabledChecks":["overdue","blocked","unassigned","intake","dependency","report","handoff","wip"]}'::jsonb;--> statement-breakpoint
-- Every project switches to simple collaboration; strict arrangement stays available in the project's settings.
-- Strict projects take the next scenario version and turn off triage and review where they hold no work, as switching
-- in the settings does.
CREATE TEMP TABLE "switched_projects" ON COMMIT DROP AS
SELECT "tenant_id", "id" FROM "projects" WHERE "scenario"->>'preset' = 'strict';--> statement-breakpoint
UPDATE "projects" SET
  "scenario" = jsonb_set("scenario", '{preset}', '"simple"') || jsonb_build_object('version', ("scenario"->>'version')::int + 1),
  "row_version" = "row_version" + 1
WHERE ("tenant_id", "id") IN (SELECT "tenant_id", "id" FROM "switched_projects");--> statement-breakpoint
-- Strict work that has not started and has no arrangement history moves to simple collaboration, out of triage into
-- backlog, as the explicit migration of one item does. Work already assigned, planned or approved keeps strict
-- arrangement and finishes under it. An untriaged item with no recorded creator stays where it is.
CREATE TEMP TABLE "migrated_issues" ON COMMIT DROP AS
SELECT "issue"."tenant_id", "issue"."id", "issue"."status", "issue"."status_id", "issue"."handler_id", "issue"."owner_id",
  ("project"."scenario"->>'version')::int AS "scenario_version"
FROM "issues" AS "issue"
INNER JOIN "projects" AS "project" ON "project"."tenant_id" = "issue"."tenant_id" AND "project"."id" = "issue"."project_id"
WHERE "issue"."workflow"->>'preset' = 'strict' AND "issue"."status" IN ('triage', 'backlog')
  AND ("issue"."status" = 'backlog' OR "issue"."owner_id" IS NOT NULL)
  AND "issue"."assignee_id" IS NULL AND "issue"."assignment_status" IS NULL
  AND "issue"."actual_started_at" IS NULL AND "issue"."actual_completed_at" IS NULL
  AND "issue"."proposed_due_at" IS NULL AND "issue"."committed_due_at" IS NULL
  AND "issue"."planned_start" IS NULL AND "issue"."planned_end" IS NULL
  AND NOT EXISTS (SELECT 1 FROM "allocations" AS "a" WHERE "a"."tenant_id" = "issue"."tenant_id" AND "a"."issue_id" = "issue"."id")
  AND NOT EXISTS (SELECT 1 FROM "issue_commitments" AS "c" WHERE "c"."tenant_id" = "issue"."tenant_id" AND "c"."issue_id" = "issue"."id")
  AND NOT EXISTS (SELECT 1 FROM "proposals" AS "p" WHERE "p"."tenant_id" = "issue"."tenant_id" AND "p"."content"->>'issueId' = "issue"."id"::text)
  AND NOT EXISTS (SELECT 1 FROM "issue_feature_histories" AS "h" WHERE "h"."tenant_id" = "issue"."tenant_id" AND "h"."issue_id" = "issue"."id")
  AND NOT EXISTS (SELECT 1 FROM "issue_feature_history_links" AS "l" WHERE "l"."tenant_id" = "issue"."tenant_id"
    AND ("l"."issue_id" = "issue"."id" OR "l"."feature_issue_id" = "issue"."id"));--> statement-breakpoint
UPDATE "issues" AS "issue" SET
  "workflow" = jsonb_build_object('preset', 'simple', 'contractVersion', 1, 'scenarioVersion', "migrated"."scenario_version"),
  "status" = 'backlog', "row_version" = "issue"."row_version" + 1, "updated_at" = now()
FROM "migrated_issues" AS "migrated"
WHERE "issue"."tenant_id" = "migrated"."tenant_id" AND "issue"."id" = "migrated"."id";--> statement-breakpoint
INSERT INTO "issue_status_changes" ("tenant_id", "issue_id", "from_status_id", "to_status_id", "from_stage", "to_stage", "actor_id", "via", "note", "from_handler_id", "to_handler_id")
SELECT "migrated"."tenant_id", "migrated"."id", "migrated"."status_id", "issue"."status_id", 'triage', 'backlog', "migrated"."owner_id", 'system',
  '项目改为简洁协作，未开始的工作项随之从待分诊转入待规划', "migrated"."handler_id", "issue"."handler_id"
FROM "migrated_issues" AS "migrated"
INNER JOIN "issues" AS "issue" ON "issue"."tenant_id" = "migrated"."tenant_id" AND "issue"."id" = "migrated"."id"
WHERE "migrated"."status" = 'triage';--> statement-breakpoint
INSERT INTO "project_stage_settings" ("tenant_id", "project_id", "stage", "enabled")
SELECT "project"."tenant_id", "project"."id", "stage"."name", false
FROM "switched_projects" AS "project"
CROSS JOIN (VALUES ('triage'), ('review')) AS "stage"("name")
WHERE NOT EXISTS (
  SELECT 1 FROM "issues" AS "issue"
  WHERE "issue"."tenant_id" = "project"."tenant_id" AND "issue"."project_id" = "project"."id"
    AND ("issue"."status" = "stage"."name"
      OR ("stage"."name" = 'review' AND "issue"."workflow"->>'preset' = 'strict' AND "issue"."status" NOT IN ('done', 'cancelled')))
)
ON CONFLICT ("tenant_id", "project_id", "stage") DO UPDATE SET "enabled" = false WHERE "project_stage_settings"."label" IS NULL;
