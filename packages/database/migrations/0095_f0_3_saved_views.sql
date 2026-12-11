CREATE TABLE "saved_views" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"scope" text NOT NULL,
	"project_id" uuid,
	"owner_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"kind" text DEFAULT 'condition' NOT NULL,
	"source" jsonb NOT NULL,
	"query" jsonb NOT NULL,
	"display" jsonb NOT NULL,
	"fixed_issue_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"pinned" boolean DEFAULT false NOT NULL,
	"rank" integer DEFAULT 0 NOT NULL,
	"row_version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "saved_view_scope" CHECK (("saved_views"."scope" = 'project' and "saved_views"."project_id" is not null) or ("saved_views"."scope" = 'personal' and "saved_views"."project_id" is null)),
	CONSTRAINT "saved_view_kind" CHECK ("saved_views"."kind" in ('condition', 'fixed')),
	CONSTRAINT "saved_view_name" CHECK (char_length("saved_views"."name") between 1 and 60),
	CONSTRAINT "saved_view_description" CHECK (char_length("saved_views"."description") <= 500),
	CONSTRAINT "saved_view_fixed_issues" CHECK (cardinality("saved_views"."fixed_issue_ids") <= 500 and ("saved_views"."kind" = 'fixed' or cardinality("saved_views"."fixed_issue_ids") = 0))
);
--> statement-breakpoint
ALTER TABLE "saved_views" ADD CONSTRAINT "saved_views_tenant_id_project_id_projects_tenant_id_id_fk" FOREIGN KEY ("tenant_id","project_id") REFERENCES "public"."projects"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saved_views" ADD CONSTRAINT "saved_views_tenant_id_owner_id_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","owner_id") REFERENCES "public"."people"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "saved_views_project_idx" ON "saved_views" USING btree ("tenant_id","project_id") WHERE "saved_views"."project_id" is not null;--> statement-breakpoint
CREATE INDEX "saved_views_owner_idx" ON "saved_views" USING btree ("tenant_id","owner_id");