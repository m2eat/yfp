CREATE TABLE "project_handler_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"status_id" uuid NOT NULL,
	"module_id" uuid,
	"kind" text,
	"label" text,
	"person_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"row_version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_handler_rules_tenant_id_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "project_handler_rule_kind" CHECK ("project_handler_rules"."kind" is null or "project_handler_rules"."kind" in ('feature','task','bug')),
	CONSTRAINT "project_handler_rule_label" CHECK ("project_handler_rules"."label" is null or char_length("project_handler_rules"."label") between 1 and 30)
);
--> statement-breakpoint
ALTER TABLE "project_handler_rules" ADD CONSTRAINT "project_handler_rules_tenant_id_project_id_projects_tenant_id_id_fk" FOREIGN KEY ("tenant_id","project_id") REFERENCES "public"."projects"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_handler_rules" ADD CONSTRAINT "project_handler_rules_tenant_id_status_id_project_statuses_tenant_id_id_fk" FOREIGN KEY ("tenant_id","status_id") REFERENCES "public"."project_statuses"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_handler_rules" ADD CONSTRAINT "project_handler_rules_tenant_id_module_id_project_modules_tenant_id_id_fk" FOREIGN KEY ("tenant_id","module_id") REFERENCES "public"."project_modules"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_handler_rules" ADD CONSTRAINT "project_handler_rules_tenant_id_person_id_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","person_id") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "project_handler_rules_status_idx" ON "project_handler_rules" USING btree ("tenant_id","status_id","position");