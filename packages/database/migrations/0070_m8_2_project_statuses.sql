CREATE TABLE "issue_status_changes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"issue_id" uuid NOT NULL,
	"from_status_id" uuid,
	"to_status_id" uuid NOT NULL,
	"from_stage" text,
	"to_stage" text NOT NULL,
	"actor_id" uuid NOT NULL,
	"via" text NOT NULL,
	"run_id" uuid,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "issue_status_change_via" CHECK ("issue_status_changes"."via" in ('ui','agent','automation','webhook','system')),
	CONSTRAINT "issue_status_change_from" CHECK (("issue_status_changes"."from_status_id" is null) = ("issue_status_changes"."from_stage" is null)),
	CONSTRAINT "issue_status_change_note" CHECK ("issue_status_changes"."note" is null or char_length("issue_status_changes"."note") <= 2000)
);
--> statement-breakpoint
CREATE TABLE "project_statuses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"stage" text NOT NULL,
	"color" text NOT NULL,
	"position" integer NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"archived" boolean DEFAULT false NOT NULL,
	"row_version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_statuses_tenant_id_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "project_statuses_stage_unique" UNIQUE("tenant_id","project_id","id","stage"),
	CONSTRAINT "project_status_stage" CHECK ("project_statuses"."stage" in ('triage','backlog','planned','active','review','done','cancelled')),
	CONSTRAINT "project_status_color" CHECK ("project_statuses"."color" in ('grey','blue','cyan','green','orange','red','purple','violet','indigo','teal','amber','pink')),
	CONSTRAINT "project_status_name" CHECK (char_length("project_statuses"."name") between 1 and 30 and "project_statuses"."name" = btrim("project_statuses"."name")),
	CONSTRAINT "project_status_description" CHECK (char_length("project_statuses"."description") <= 200)
);
--> statement-breakpoint
ALTER TABLE "issue_status_changes" ADD CONSTRAINT "issue_status_changes_tenant_id_issue_id_issues_tenant_id_id_fk" FOREIGN KEY ("tenant_id","issue_id") REFERENCES "public"."issues"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_status_changes" ADD CONSTRAINT "issue_status_changes_tenant_id_from_status_id_project_statuses_tenant_id_id_fk" FOREIGN KEY ("tenant_id","from_status_id") REFERENCES "public"."project_statuses"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_status_changes" ADD CONSTRAINT "issue_status_changes_tenant_id_to_status_id_project_statuses_tenant_id_id_fk" FOREIGN KEY ("tenant_id","to_status_id") REFERENCES "public"."project_statuses"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_status_changes" ADD CONSTRAINT "issue_status_changes_tenant_id_actor_id_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","actor_id") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_statuses" ADD CONSTRAINT "project_statuses_tenant_id_project_id_projects_tenant_id_id_fk" FOREIGN KEY ("tenant_id","project_id") REFERENCES "public"."projects"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "issue_status_changes_issue_idx" ON "issue_status_changes" USING btree ("tenant_id","issue_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "project_statuses_name_unique" ON "project_statuses" USING btree ("tenant_id","project_id",lower("name")) WHERE not "project_statuses"."archived";--> statement-breakpoint
CREATE INDEX "project_statuses_stage_idx" ON "project_statuses" USING btree ("tenant_id","project_id","stage","position");--> statement-breakpoint
-- One status per stage for every project, named as the stages were shown before; 待评审 becomes 待验收.
CREATE FUNCTION "create_default_project_statuses"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO "project_statuses" ("tenant_id", "project_id", "name", "stage", "color", "position")
  SELECT NEW."tenant_id", NEW."id", defaults.name, defaults.stage, defaults.color, defaults.position
  FROM (VALUES
    ('待分诊', 'triage', 'grey', 0), ('待规划', 'backlog', 'grey', 0), ('已计划', 'planned', 'blue', 0), ('进行中', 'active', 'cyan', 0),
    ('待验收', 'review', 'purple', 0), ('已完成', 'done', 'green', 0), ('已取消', 'cancelled', 'red', 0)
  ) AS defaults(name, stage, color, position);
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "projects_default_statuses" AFTER INSERT ON "projects" FOR EACH ROW EXECUTE FUNCTION "create_default_project_statuses"();--> statement-breakpoint
INSERT INTO "project_statuses" ("tenant_id", "project_id", "name", "stage", "color", "position")
SELECT "projects"."tenant_id", "projects"."id", defaults.name, defaults.stage, defaults.color, defaults.position
FROM "projects" CROSS JOIN (VALUES
  ('待分诊', 'triage', 'grey', 0), ('待规划', 'backlog', 'grey', 0), ('已计划', 'planned', 'blue', 0), ('进行中', 'active', 'cyan', 0),
  ('待验收', 'review', 'purple', 0), ('已完成', 'done', 'green', 0), ('已取消', 'cancelled', 'red', 0)
) AS defaults(name, stage, color, position);--> statement-breakpoint
ALTER TABLE "issues" ADD COLUMN "status_id" uuid;--> statement-breakpoint
UPDATE "issues" SET "status_id" = "status"."id" FROM "project_statuses" AS "status"
WHERE "status"."tenant_id" = "issues"."tenant_id" AND "status"."project_id" = "issues"."project_id" AND "status"."stage" = "issues"."status";--> statement-breakpoint
ALTER TABLE "issues" ALTER COLUMN "status_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "issues" ADD CONSTRAINT "issues_status_fk" FOREIGN KEY ("tenant_id","project_id","status_id","status") REFERENCES "public"."project_statuses"("tenant_id","project_id","id","stage") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- An issue inserted without a status, or moved to another stage without naming one, lands on that stage's first active status.
CREATE FUNCTION "assign_issue_default_status"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (TG_OP = 'INSERT' AND NEW."status_id" IS NULL)
    OR (TG_OP = 'UPDATE' AND NEW."status" IS DISTINCT FROM OLD."status" AND NEW."status_id" IS NOT DISTINCT FROM OLD."status_id") THEN
    SELECT "id" INTO NEW."status_id" FROM "project_statuses"
    WHERE "tenant_id" = NEW."tenant_id" AND "project_id" = NEW."project_id" AND "stage" = NEW."status" AND NOT "archived"
    ORDER BY "position", "created_at", "id" LIMIT 1;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "issues_default_status" BEFORE INSERT OR UPDATE OF "status", "status_id" ON "issues" FOR EACH ROW EXECUTE FUNCTION "assign_issue_default_status"();
