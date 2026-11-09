CREATE TABLE "project_severity_settings" (
	"tenant_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"level" text NOT NULL,
	"label" text,
	"color" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	CONSTRAINT "project_severity_settings_tenant_id_project_id_level_pk" PRIMARY KEY("tenant_id","project_id","level"),
	CONSTRAINT "project_severity_setting_level" CHECK ("project_severity_settings"."level" in ('blocker','critical','major','minor')),
	CONSTRAINT "project_severity_setting_label" CHECK ("project_severity_settings"."label" is null or char_length("project_severity_settings"."label") between 1 and 10),
	CONSTRAINT "project_severity_setting_color" CHECK ("project_severity_settings"."color" in ('grey','blue','cyan','green','orange','red','purple','violet','indigo','teal','amber','pink')),
	CONSTRAINT "project_severity_setting_description" CHECK (char_length("project_severity_settings"."description") <= 200)
);
--> statement-breakpoint
ALTER TABLE "person_board_preferences" DROP CONSTRAINT "person_board_card_fields";--> statement-breakpoint
ALTER TABLE "projects" DROP CONSTRAINT "project_card_fields";--> statement-breakpoint
ALTER TABLE "issues" ADD COLUMN "severity" text;--> statement-breakpoint
-- Only defects have a severity: a defect without one starts at `major`, other types never keep one. Every insert path
-- and every change of type gets this, so callers only name a severity when they choose one.
CREATE FUNCTION "assign_issue_severity"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."kind" <> 'bug' THEN
    NEW."severity" := NULL;
  ELSIF NEW."severity" IS NULL THEN
    NEW."severity" := 'major';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "issues_severity" BEFORE INSERT OR UPDATE OF "kind", "severity" ON "issues" FOR EACH ROW EXECUTE FUNCTION "assign_issue_severity"();--> statement-breakpoint
UPDATE "issues" SET "severity" = 'major' WHERE "kind" = 'bug';--> statement-breakpoint
ALTER TABLE "project_severity_settings" ADD CONSTRAINT "project_severity_settings_tenant_id_project_id_projects_tenant_id_id_fk" FOREIGN KEY ("tenant_id","project_id") REFERENCES "public"."projects"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issues" ADD CONSTRAINT "issue_severity" CHECK (("issues"."kind" = 'bug') = ("issues"."severity" is not null) and ("issues"."severity" is null or "issues"."severity" in ('blocker','critical','major','minor')));--> statement-breakpoint
ALTER TABLE "person_board_preferences" ADD CONSTRAINT "person_board_card_fields" CHECK ("person_board_preferences"."card_fields" is null or "person_board_preferences"."card_fields" <@ array['kind','severity','priority','labels','assignee','handler','due','module','milestone','estimate']::text[]);--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "project_card_fields" CHECK ("projects"."card_fields" is null or "projects"."card_fields" <@ array['kind','severity','priority','labels','assignee','handler','due','module','milestone','estimate']::text[]);--> statement-breakpoint
UPDATE "automations" SET "conditions" = "conditions" || '{"severities":[]}'::jsonb WHERE NOT ("conditions" ? 'severities');
