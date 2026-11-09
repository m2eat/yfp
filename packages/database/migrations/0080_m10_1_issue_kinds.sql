CREATE TABLE "project_kind_settings" (
	"tenant_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"label" text,
	"color" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	CONSTRAINT "project_kind_settings_tenant_id_project_id_kind_pk" PRIMARY KEY("tenant_id","project_id","kind"),
	CONSTRAINT "project_kind_setting_kind" CHECK ("project_kind_settings"."kind" in ('feature','task','bug')),
	CONSTRAINT "project_kind_setting_default" CHECK ("project_kind_settings"."enabled" or "project_kind_settings"."kind" <> 'feature'),
	CONSTRAINT "project_kind_setting_label" CHECK ("project_kind_settings"."label" is null or char_length("project_kind_settings"."label") between 1 and 10),
	CONSTRAINT "project_kind_setting_color" CHECK ("project_kind_settings"."color" in ('grey','blue','cyan','green','orange','red','purple','violet','indigo','teal','amber','pink'))
);
--> statement-breakpoint
ALTER TABLE "issues" DROP CONSTRAINT "issue_kind";--> statement-breakpoint
ALTER TABLE "project_kind_settings" ADD CONSTRAINT "project_kind_settings_tenant_id_project_id_projects_tenant_id_id_fk" FOREIGN KEY ("tenant_id","project_id") REFERENCES "public"."projects"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- `issue` always meant a defect (CSV called it 缺陷); it becomes `bug`, next to the new `task`.
UPDATE "issues" SET "kind" = 'bug' WHERE "kind" = 'issue';--> statement-breakpoint
ALTER TABLE "issues" ADD CONSTRAINT "issue_kind" CHECK ("issues"."kind" in ('feature','task','bug'));--> statement-breakpoint
-- Stored copies read back as input: undo of field edits and batch edits awaiting confirmation. Plan baselines are
-- evidence and keep `issue`; readers treat it as `bug`.
UPDATE "command_activities" SET "undo" = jsonb_set("undo", '{previous,kind}', '"bug"'::jsonb)
WHERE "undo"->'previous'->>'kind' = 'issue';--> statement-breakpoint
UPDATE "command_activities" SET "input" = jsonb_set("input", '{items}', (
  SELECT jsonb_agg(CASE WHEN item->'changes'->>'kind' = 'issue' THEN jsonb_set(item, '{changes,kind}', '"bug"'::jsonb) ELSE item END ORDER BY position)
  FROM jsonb_array_elements("input"->'items') WITH ORDINALITY AS entry(item, position)
)) WHERE jsonb_typeof("input"->'items') = 'array'
  AND EXISTS (SELECT 1 FROM jsonb_array_elements("input"->'items') AS item WHERE item->'changes'->>'kind' = 'issue');--> statement-breakpoint
UPDATE "automations" SET "conditions" = "conditions" || '{"kinds":[]}'::jsonb WHERE NOT ("conditions" ? 'kinds');
