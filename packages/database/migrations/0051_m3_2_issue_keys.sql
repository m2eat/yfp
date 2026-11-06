CREATE TABLE "project_key_aliases" (
	"tenant_id" uuid NOT NULL,
	"key" text NOT NULL,
	"project_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_key_aliases_tenant_id_key_pk" PRIMARY KEY("tenant_id","key")
);
--> statement-breakpoint
ALTER TABLE "issues" ADD COLUMN "number" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "issues" ADD COLUMN "key" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "key" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "next_issue_number" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
-- Existing projects get P1, P2, … per tenant (by name); administrators can choose real prefixes later.
UPDATE "projects" AS p SET "key" = 'P' || numbered.n
FROM (SELECT "id", row_number() OVER (PARTITION BY "tenant_id" ORDER BY "name", "id") AS n FROM "projects") AS numbered
WHERE p."id" = numbered."id";--> statement-breakpoint
-- Existing work items are numbered per project in creation order.
UPDATE "issues" AS i SET "number" = numbered.n, "key" = p."key" || '-' || numbered.n
FROM (SELECT "id", row_number() OVER (PARTITION BY "tenant_id", "project_id" ORDER BY "created_at", "id") AS n FROM "issues") AS numbered,
  "projects" AS p
WHERE i."id" = numbered."id" AND p."tenant_id" = i."tenant_id" AND p."id" = i."project_id";--> statement-breakpoint
UPDATE "projects" AS p SET "next_issue_number" = coalesce((SELECT max(i."number") FROM "issues" i WHERE i."tenant_id" = p."tenant_id" AND i."project_id" = p."id"), 0) + 1;--> statement-breakpoint
ALTER TABLE "project_key_aliases" ADD CONSTRAINT "project_key_aliases_tenant_id_project_id_projects_tenant_id_id_fk" FOREIGN KEY ("tenant_id","project_id") REFERENCES "public"."projects"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "issues_key_idx" ON "issues" USING btree ("tenant_id","key");--> statement-breakpoint
ALTER TABLE "issues" ADD CONSTRAINT "issues_project_number_unique" UNIQUE("tenant_id","project_id","number");--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_key_unique" UNIQUE("tenant_id","key");--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "project_key" CHECK ("projects"."key" ~ '^[A-Z][A-Z0-9]{1,9}$');--> statement-breakpoint
CREATE FUNCTION "assign_project_key"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."key" IS NULL OR NEW."key" = '' THEN
    SELECT 'P' || (coalesce(max(substring("key" FROM 2)::integer), 0) + 1) INTO NEW."key"
    FROM "projects" WHERE "tenant_id" = NEW."tenant_id" AND "key" ~ '^P[0-9]{1,9}$';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "projects_assign_key" BEFORE INSERT ON "projects" FOR EACH ROW EXECUTE FUNCTION "assign_project_key"();--> statement-breakpoint
-- Every insert path gets the next number of its project; the project row lock serializes numbering per project.
CREATE FUNCTION "assign_issue_number"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE project_key text;
BEGIN
  UPDATE "projects" SET "next_issue_number" = "next_issue_number" + 1
  WHERE "tenant_id" = NEW."tenant_id" AND "id" = NEW."project_id"
  RETURNING "next_issue_number" - 1, "key" INTO NEW."number", project_key;
  NEW."key" := project_key || '-' || NEW."number";
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "issues_assign_number" BEFORE INSERT ON "issues" FOR EACH ROW EXECUTE FUNCTION "assign_issue_number"();
