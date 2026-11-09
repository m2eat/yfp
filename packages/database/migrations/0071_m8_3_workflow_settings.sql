CREATE TABLE "project_priority_settings" (
	"tenant_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"level" text NOT NULL,
	"label" text,
	"color" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	CONSTRAINT "project_priority_settings_tenant_id_project_id_level_pk" PRIMARY KEY("tenant_id","project_id","level"),
	CONSTRAINT "project_priority_setting_level" CHECK ("project_priority_settings"."level" in ('urgent','high','medium','low','none')),
	CONSTRAINT "project_priority_setting_default" CHECK ("project_priority_settings"."enabled" or "project_priority_settings"."level" <> 'medium'),
	CONSTRAINT "project_priority_setting_label" CHECK ("project_priority_settings"."label" is null or char_length("project_priority_settings"."label") between 1 and 10),
	CONSTRAINT "project_priority_setting_color" CHECK ("project_priority_settings"."color" in ('grey','blue','cyan','green','orange','red','purple','violet','indigo','teal','amber','pink')),
	CONSTRAINT "project_priority_setting_description" CHECK (char_length("project_priority_settings"."description") <= 200)
);
--> statement-breakpoint
CREATE TABLE "project_stage_settings" (
	"tenant_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"stage" text NOT NULL,
	"label" text,
	"enabled" boolean DEFAULT true NOT NULL,
	CONSTRAINT "project_stage_settings_tenant_id_project_id_stage_pk" PRIMARY KEY("tenant_id","project_id","stage"),
	CONSTRAINT "project_stage_setting_stage" CHECK ("project_stage_settings"."stage" in ('triage','backlog','planned','active','review','done','cancelled')),
	CONSTRAINT "project_stage_setting_optional" CHECK ("project_stage_settings"."enabled" or "project_stage_settings"."stage" in ('triage','review')),
	CONSTRAINT "project_stage_setting_label" CHECK ("project_stage_settings"."label" is null or char_length("project_stage_settings"."label") between 1 and 20)
);
--> statement-breakpoint
ALTER TABLE "project_priority_settings" ADD CONSTRAINT "project_priority_settings_tenant_id_project_id_projects_tenant_id_id_fk" FOREIGN KEY ("tenant_id","project_id") REFERENCES "public"."projects"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_stage_settings" ADD CONSTRAINT "project_stage_settings_tenant_id_project_id_projects_tenant_id_id_fk" FOREIGN KEY ("tenant_id","project_id") REFERENCES "public"."projects"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- Simple-collaboration projects never triage or review; switch those stages off where no work uses them.
INSERT INTO "project_stage_settings" ("tenant_id", "project_id", "stage", "enabled")
SELECT "project"."tenant_id", "project"."id", "stage"."name", false
FROM "projects" AS "project" CROSS JOIN (VALUES ('triage'), ('review')) AS "stage"("name")
WHERE "project"."scenario"->>'preset' = 'simple'
  AND NOT EXISTS (
    SELECT 1 FROM "issues" WHERE "issues"."tenant_id" = "project"."tenant_id" AND "issues"."project_id" = "project"."id"
      AND ("issues"."status" = "stage"."name"
        OR ("stage"."name" = 'review' AND "issues"."workflow"->>'preset' = 'strict' AND "issues"."status" NOT IN ('done', 'cancelled')))
  );
