CREATE TABLE "project_labels" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"color" text DEFAULT 'grey' NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"archived" boolean DEFAULT false NOT NULL,
	"row_version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_labels_tenant_id_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "project_label_name" CHECK (char_length("project_labels"."name") between 1 and 30 and "project_labels"."name" = btrim("project_labels"."name")),
	CONSTRAINT "project_label_color" CHECK ("project_labels"."color" in ('grey','blue','cyan','green','orange','red','purple','violet','indigo','teal','amber','pink')),
	CONSTRAINT "project_label_description" CHECK (char_length("project_labels"."description") <= 200)
);
--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "free_labels" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "project_labels" ADD CONSTRAINT "project_labels_tenant_id_project_id_projects_tenant_id_id_fk" FOREIGN KEY ("tenant_id","project_id") REFERENCES "public"."projects"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "project_labels_name_unique" ON "project_labels" USING btree ("tenant_id","project_id",lower("name")) WHERE not "project_labels"."archived";--> statement-breakpoint
-- Every label already in use joins its project's library. Spellings that differ only in case become one label, named
-- as most work items spell it; the items keep their spelling until they are next edited or the label is renamed.
INSERT INTO "project_labels" ("tenant_id", "project_id", "name")
SELECT DISTINCT ON ("tenant_id", "project_id", lower("label")) "tenant_id", "project_id", "label"
FROM (
  SELECT "issues"."tenant_id", "issues"."project_id", "entry"."label", count(*) AS "uses"
  FROM "issues", unnest("issues"."labels") AS "entry"("label")
  GROUP BY 1, 2, 3
) AS "used"
ORDER BY "tenant_id", "project_id", lower("label"), "uses" DESC, "label";
