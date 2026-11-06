CREATE TABLE "role_grants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"role_key" text NOT NULL,
	"resource_type" text NOT NULL,
	"resource_id" uuid NOT NULL,
	"scope_version" integer DEFAULT 0 NOT NULL,
	"include_descendants" boolean DEFAULT false NOT NULL,
	"valid_until" timestamp with time zone,
	"row_version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "role_grants_tenant_id_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "role_grants_scope_unique" UNIQUE("tenant_id","person_id","resource_type","resource_id","scope_version"),
	CONSTRAINT "role_grants_versions" CHECK ("role_grants"."scope_version" >= 0 and "role_grants"."row_version" > 0),
	CONSTRAINT "role_grants_identity" CHECK (length("role_grants"."role_key") > 0 and length("role_grants"."resource_type") > 0)
);
--> statement-breakpoint
-- Capture each old authority exactly once before removing it. Existing business
-- object IDs and participation/policy rows are unchanged.
LOCK TABLE "tenants", "people", "memberships", "report_team_policies" IN ACCESS EXCLUSIVE MODE;
--> statement-breakpoint
ALTER TABLE "memberships" DROP CONSTRAINT "membership_role";--> statement-breakpoint
ALTER TABLE "memberships" DROP CONSTRAINT "membership_descendant_scope";--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "authorization_version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "role_grants" ADD CONSTRAINT "role_grants_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_grants" ADD CONSTRAINT "role_grants_tenant_id_person_id_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","person_id") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "role_grants_resource_idx" ON "role_grants" USING btree ("tenant_id","resource_type","resource_id","scope_version");--> statement-breakpoint
INSERT INTO "role_grants" ("tenant_id", "person_id", "role_key", "resource_type", "resource_id", "row_version")
SELECT "tenant_id", "id", 'identity.organization-admin', 'identity.organization', "tenant_id", "row_version"
FROM "people" WHERE "is_admin" = true;
--> statement-breakpoint
INSERT INTO "role_grants" ("tenant_id", "person_id", "role_key", "resource_type", "resource_id", "include_descendants", "valid_until", "row_version")
SELECT "tenant_id", "person_id",
  CASE "role" WHEN 'manager' THEN 'work.project-manager' ELSE 'work.project-member' END,
  'work.project', "project_id", "include_descendants", "valid_until", "row_version"
FROM "memberships";
--> statement-breakpoint
-- Every policy keeps its own manager set. Only the owner-selected effective
-- policy authorizes current reading; old/future versions are not global grants.
INSERT INTO "role_grants" ("tenant_id", "person_id", "role_key", "resource_type", "resource_id", "scope_version")
SELECT DISTINCT policy."tenant_id", manager."person_id", 'reports.team-manager',
  'reports.team-policy', policy."team_id", policy."version"
FROM "report_team_policies" policy
CROSS JOIN LATERAL unnest(policy."manager_ids") AS manager("person_id");
--> statement-breakpoint
ALTER TABLE "report_team_policies" DROP COLUMN "manager_ids";--> statement-breakpoint
ALTER TABLE "memberships" DROP COLUMN "role";--> statement-breakpoint
ALTER TABLE "memberships" DROP COLUMN "include_descendants";--> statement-breakpoint
ALTER TABLE "memberships" DROP COLUMN "valid_until";--> statement-breakpoint
ALTER TABLE "people" DROP COLUMN "is_admin";