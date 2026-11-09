ALTER TABLE "person_board_preferences" DROP CONSTRAINT "person_board_card_fields";--> statement-breakpoint
ALTER TABLE "projects" DROP CONSTRAINT "project_card_fields";--> statement-breakpoint
ALTER TABLE "issue_status_changes" ADD COLUMN "from_handler_id" uuid;--> statement-breakpoint
ALTER TABLE "issue_status_changes" ADD COLUMN "to_handler_id" uuid;--> statement-breakpoint
ALTER TABLE "issues" ADD COLUMN "handler_role" text;--> statement-breakpoint
ALTER TABLE "issues" ADD COLUMN "handler_id" uuid;--> statement-breakpoint
ALTER TABLE "project_statuses" ADD COLUMN "handler_role" text;--> statement-breakpoint
ALTER TABLE "issue_status_changes" ADD CONSTRAINT "issue_status_changes_tenant_id_from_handler_id_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","from_handler_id") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_status_changes" ADD CONSTRAINT "issue_status_changes_tenant_id_to_handler_id_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","to_handler_id") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issues" ADD CONSTRAINT "issues_tenant_id_handler_id_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","handler_id") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "issues_handler_idx" ON "issues" USING btree ("tenant_id","handler_id") WHERE "issues"."handler_id" is not null and "issues"."status" not in ('done', 'cancelled');--> statement-breakpoint
ALTER TABLE "issues" ADD CONSTRAINT "issue_handler_role" CHECK ("issues"."handler_role" is null or "issues"."handler_role" in ('creator','assignee','reviewer','tester','acceptor','releaser'));--> statement-breakpoint
ALTER TABLE "person_board_preferences" ADD CONSTRAINT "person_board_card_fields" CHECK ("person_board_preferences"."card_fields" is null or "person_board_preferences"."card_fields" <@ array['kind','priority','labels','assignee','handler','due','module','milestone','estimate']::text[]);--> statement-breakpoint
ALTER TABLE "project_statuses" ADD CONSTRAINT "project_status_handler_role" CHECK ("project_statuses"."handler_role" is null or "project_statuses"."handler_role" in ('creator','assignee','reviewer','tester','acceptor','releaser'));--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "project_card_fields" CHECK ("projects"."card_fields" is null or "projects"."card_fields" <@ array['kind','priority','labels','assignee','handler','due','module','milestone','estimate']::text[]);--> statement-breakpoint
-- The assignee does planned and active work, the acceptor accepts it; other stages have no handler.
UPDATE "project_statuses" SET "handler_role" = CASE "stage" WHEN 'planned' THEN 'assignee' WHEN 'active' THEN 'assignee' WHEN 'review' THEN 'acceptor' END;--> statement-breakpoint
CREATE OR REPLACE FUNCTION "create_default_project_statuses"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO "project_statuses" ("tenant_id", "project_id", "name", "stage", "color", "position", "handler_role")
  SELECT NEW."tenant_id", NEW."id", defaults.name, defaults.stage, defaults.color, defaults.position, defaults.handler_role
  FROM (VALUES
    ('待分诊', 'triage', 'grey', 0, NULL), ('待规划', 'backlog', 'grey', 0, NULL), ('已计划', 'planned', 'blue', 0, 'assignee'),
    ('进行中', 'active', 'cyan', 0, 'assignee'), ('待验收', 'review', 'purple', 0, 'acceptor'), ('已完成', 'done', 'green', 0, NULL),
    ('已取消', 'cancelled', 'red', 0, NULL)
  ) AS defaults(name, stage, color, position, handler_role);
  RETURN NEW;
END;
$$;--> statement-breakpoint
-- Work entering a status takes the status's handler role; the handler is whoever holds that role on the issue, now and
-- after the role changes hands. Runs after "issues_default_status", which may have just picked the status.
CREATE FUNCTION "assign_issue_handler"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' OR NEW."status_id" IS DISTINCT FROM OLD."status_id" THEN
    SELECT "handler_role" INTO NEW."handler_role" FROM "project_statuses"
    WHERE "tenant_id" = NEW."tenant_id" AND "id" = NEW."status_id";
  END IF;
  NEW."handler_id" := CASE NEW."handler_role"
    WHEN 'creator' THEN NEW."owner_id" WHEN 'assignee' THEN NEW."assignee_id" WHEN 'reviewer' THEN NEW."reviewer_id"
    WHEN 'tester' THEN NEW."tester_id" WHEN 'acceptor' THEN NEW."acceptor_id" WHEN 'releaser' THEN NEW."releaser_id" END;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "issues_handler" BEFORE INSERT OR UPDATE ON "issues" FOR EACH ROW EXECUTE FUNCTION "assign_issue_handler"();--> statement-breakpoint
UPDATE "issues" SET "handler_role" = "status"."handler_role" FROM "project_statuses" AS "status"
WHERE "status"."tenant_id" = "issues"."tenant_id" AND "status"."id" = "issues"."status_id";
