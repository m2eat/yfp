ALTER TABLE "issue_status_changes" ADD COLUMN "fields" jsonb;--> statement-breakpoint
ALTER TABLE "project_statuses" ADD COLUMN "claimable" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "project_statuses" ADD COLUMN "requires_note" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "project_statuses" ADD COLUMN "entry_fields" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "project_statuses" ADD CONSTRAINT "project_status_entry_fields" CHECK (cardinality("project_statuses"."entry_fields") <= 5);--> statement-breakpoint
-- Review work waits for any member with the acceptance duty when nobody is named to accept it, as before.
UPDATE "project_statuses" SET "claimable" = true WHERE "stage" = 'review';--> statement-breakpoint
CREATE OR REPLACE FUNCTION "create_default_project_statuses"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO "project_statuses" ("tenant_id", "project_id", "name", "stage", "color", "position", "handler_role", "claimable")
  SELECT NEW."tenant_id", NEW."id", defaults.name, defaults.stage, defaults.color, defaults.position, defaults.handler_role, defaults.claimable
  FROM (VALUES
    ('待分诊', 'triage', 'grey', 0, NULL, false), ('待规划', 'backlog', 'grey', 0, NULL, false), ('已计划', 'planned', 'blue', 0, 'assignee', false),
    ('进行中', 'active', 'cyan', 0, 'assignee', false), ('待验收', 'review', 'purple', 0, 'acceptor', true), ('已完成', 'done', 'green', 0, NULL, false),
    ('已取消', 'cancelled', 'red', 0, NULL, false)
  ) AS defaults(name, stage, color, position, handler_role, claimable);
  RETURN NEW;
END;
$$;
