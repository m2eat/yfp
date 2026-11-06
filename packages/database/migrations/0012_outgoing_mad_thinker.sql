CREATE TABLE "report_revisions" (
	"tenant_id" uuid NOT NULL,
	"report_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"content" jsonb NOT NULL,
	"content_hash" text NOT NULL,
	"reason" text,
	"submitted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"late" boolean NOT NULL,
	CONSTRAINT "report_revisions_tenant_id_report_id_revision_pk" PRIMARY KEY("tenant_id","report_id","revision"),
	CONSTRAINT "report_revisions_positive" CHECK ("report_revisions"."revision" > 0)
);
--> statement-breakpoint
CREATE TABLE "reports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"author_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"period_start" date NOT NULL,
	"period_end" date NOT NULL,
	"timezone" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"current_revision" integer DEFAULT 0 NOT NULL,
	"draft" jsonb,
	"draft_reason" text,
	"withdrawal_reason" text,
	"withdrawn_at" timestamp with time zone,
	"row_version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reports_tenant_id_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "reports_author_period_unique" UNIQUE("tenant_id","project_id","author_id","kind","period_start"),
	CONSTRAINT "reports_kind" CHECK ("reports"."kind" in ('daily','weekly')),
	CONSTRAINT "reports_status" CHECK ("reports"."status" in ('draft','submitted','withdrawn')),
	CONSTRAINT "reports_period" CHECK ("reports"."period_end" > "reports"."period_start"),
	CONSTRAINT "reports_versions" CHECK ("reports"."row_version" > 0 and "reports"."current_revision" >= 0),
	CONSTRAINT "reports_submission" CHECK (("reports"."status" = 'draft' and "reports"."current_revision" = 0 and "reports"."draft" is not null) or ("reports"."status" in ('submitted','withdrawn') and "reports"."current_revision" > 0))
);
--> statement-breakpoint
ALTER TABLE "report_revisions" ADD CONSTRAINT "report_revisions_tenant_id_report_id_reports_tenant_id_id_fk" FOREIGN KEY ("tenant_id","report_id") REFERENCES "public"."reports"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reports" ADD CONSTRAINT "reports_tenant_id_project_id_projects_tenant_id_id_fk" FOREIGN KEY ("tenant_id","project_id") REFERENCES "public"."projects"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reports" ADD CONSTRAINT "reports_tenant_id_author_id_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","author_id") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "reports_author_updated_idx" ON "reports" USING btree ("tenant_id","author_id","updated_at");--> statement-breakpoint
CREATE INDEX "reports_project_period_idx" ON "reports" USING btree ("tenant_id","project_id","kind","period_start","status");