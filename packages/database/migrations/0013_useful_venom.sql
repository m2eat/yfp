ALTER TABLE "reports" DROP CONSTRAINT "reports_author_period_unique";--> statement-breakpoint
ALTER TABLE "reports" DROP CONSTRAINT "reports_kind";--> statement-breakpoint
ALTER TABLE "reports" DROP CONSTRAINT "reports_tenant_id_project_id_projects_tenant_id_id_fk";--> statement-breakpoint
DROP INDEX "reports_project_period_idx";--> statement-breakpoint
ALTER TABLE "report_revisions" ADD COLUMN "audience" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "report_revisions" ADD COLUMN "confirmed_by" uuid;--> statement-breakpoint
ALTER TABLE "report_revisions" ADD COLUMN "legacy_content" jsonb;--> statement-breakpoint
ALTER TABLE "report_revisions" ADD COLUMN "legacy_content_hash" text;--> statement-breakpoint
ALTER TABLE "reports" ADD COLUMN "subject" text DEFAULT 'personal' NOT NULL;--> statement-breakpoint
ALTER TABLE "reports" ADD COLUMN "scope_id" uuid;--> statement-breakpoint
ALTER TABLE "reports" ADD COLUMN "include_descendants" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "reports" ADD COLUMN "legacy" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "reports" ADD COLUMN "legacy_project_id" uuid;--> statement-breakpoint
ALTER TABLE "teams" ADD COLUMN "report_owner_id" uuid;--> statement-breakpoint
UPDATE "reports" SET "legacy" = true, "subject" = 'personal', "scope_id" = null, "include_descendants" = false, "legacy_project_id" = "project_id";--> statement-breakpoint
UPDATE "report_revisions" AS revision SET "confirmed_by" = report."author_id", "legacy_content" = revision."content", "legacy_content_hash" = revision."content_hash" FROM "reports" AS report WHERE report."tenant_id" = revision."tenant_id" AND report."id" = revision."report_id";--> statement-breakpoint
ALTER TABLE "report_revisions" ALTER COLUMN "confirmed_by" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "reports" ALTER COLUMN "subject" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "report_revisions" ADD CONSTRAINT "report_revisions_tenant_id_confirmed_by_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","confirmed_by") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reports" ADD CONSTRAINT "reports_tenant_id_legacy_project_id_projects_tenant_id_id_fk" FOREIGN KEY ("tenant_id","legacy_project_id") REFERENCES "public"."projects"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "teams" ADD CONSTRAINT "teams_tenant_id_report_owner_id_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","report_owner_id") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "reports_personal_period_unique" ON "reports" USING btree ("tenant_id","author_id","kind","period_start") WHERE "reports"."subject" = 'personal' and not "reports"."legacy";--> statement-breakpoint
CREATE UNIQUE INDEX "reports_summary_period_unique" ON "reports" USING btree ("tenant_id","subject","scope_id","kind","period_start","include_descendants") WHERE "reports"."subject" in ('project','team') and not "reports"."legacy";--> statement-breakpoint
CREATE INDEX "reports_scope_period_idx" ON "reports" USING btree ("tenant_id","subject","scope_id","kind","period_start","status");--> statement-breakpoint
ALTER TABLE "reports" DROP COLUMN "project_id";--> statement-breakpoint
ALTER TABLE "reports" ADD CONSTRAINT "reports_subject" CHECK ("reports"."subject" in ('personal','project','team'));--> statement-breakpoint
ALTER TABLE "reports" ADD CONSTRAINT "reports_scope" CHECK (("reports"."subject" = 'personal' and "reports"."scope_id" is null and not "reports"."include_descendants") or ("reports"."subject" in ('project','team') and "reports"."scope_id" is not null and ("reports"."subject" = 'project' or not "reports"."include_descendants")));--> statement-breakpoint
ALTER TABLE "reports" ADD CONSTRAINT "reports_kind" CHECK ("reports"."kind" in ('daily','weekly','monthly'));