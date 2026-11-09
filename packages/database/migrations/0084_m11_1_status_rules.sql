CREATE TABLE "project_status_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"trigger" text NOT NULL,
	"environment" text,
	"from_status_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"to_status_id" uuid NOT NULL,
	"require_author_assignee" boolean DEFAULT true NOT NULL,
	"position" integer NOT NULL,
	"saved_by" uuid NOT NULL,
	"row_version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_status_rules_tenant_id_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "project_status_rule_trigger" CHECK ("project_status_rules"."trigger" in ('pr_opened','pr_ready','pr_merged','deployment_succeeded')),
	CONSTRAINT "project_status_rule_environment" CHECK ("project_status_rules"."environment" is null or ("project_status_rules"."trigger" = 'deployment_succeeded' and char_length("project_status_rules"."environment") between 1 and 100))
);
--> statement-breakpoint
ALTER TABLE "project_status_rules" ADD CONSTRAINT "project_status_rules_tenant_id_project_id_projects_tenant_id_id_fk" FOREIGN KEY ("tenant_id","project_id") REFERENCES "public"."projects"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_status_rules" ADD CONSTRAINT "project_status_rules_tenant_id_to_status_id_project_statuses_tenant_id_id_fk" FOREIGN KEY ("tenant_id","to_status_id") REFERENCES "public"."project_statuses"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_status_rules" ADD CONSTRAINT "project_status_rules_tenant_id_saved_by_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","saved_by") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "project_status_rules_project_idx" ON "project_status_rules" USING btree ("tenant_id","project_id","position");--> statement-breakpoint
-- Until now an opened, ready or merged PR by the assignee submitted strict work for review on connections that allow it.
-- That becomes three ordinary rules per such project, saved by the connection's creator, so the behaviour is unchanged.
INSERT INTO "project_status_rules" ("tenant_id", "project_id", "trigger", "to_status_id", "require_author_assignee", "position", "saved_by")
SELECT "source"."tenant_id", "source"."project_id", "trigger"."name", "review"."id", true, "trigger"."position", "source"."created_by"
FROM (
  SELECT DISTINCT ON ("connection"."tenant_id", "connection"."project_id") "connection"."tenant_id", "connection"."project_id", "connection"."created_by"
  FROM "code_connections" AS "connection"
  INNER JOIN "projects" AS "project" ON "project"."tenant_id" = "connection"."tenant_id" AND "project"."id" = "connection"."project_id"
  WHERE "connection"."auto_advance" AND "project"."scenario"->>'preset' = 'strict'
  ORDER BY "connection"."tenant_id", "connection"."project_id", "connection"."created_at"
) AS "source"
CROSS JOIN (VALUES ('pr_opened', 0), ('pr_ready', 1), ('pr_merged', 2)) AS "trigger"("name", "position")
CROSS JOIN LATERAL (
  SELECT "id" FROM "project_statuses"
  WHERE "tenant_id" = "source"."tenant_id" AND "project_id" = "source"."project_id" AND "stage" = 'review' AND NOT "archived"
  ORDER BY "position", "created_at", "id" LIMIT 1
) AS "review";
