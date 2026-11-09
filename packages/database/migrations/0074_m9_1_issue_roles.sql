CREATE TABLE "project_role_settings" (
	"tenant_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"role" text NOT NULL,
	"label" text NOT NULL,
	CONSTRAINT "project_role_settings_tenant_id_project_id_role_pk" PRIMARY KEY("tenant_id","project_id","role"),
	CONSTRAINT "project_role_setting_role" CHECK ("project_role_settings"."role" in ('creator','assignee','reviewer','tester','acceptor','releaser')),
	CONSTRAINT "project_role_setting_label" CHECK (char_length("project_role_settings"."label") between 1 and 10)
);
--> statement-breakpoint
ALTER TABLE "memberships" DROP CONSTRAINT "membership_duties";--> statement-breakpoint
ALTER TABLE "positions" DROP CONSTRAINT "position_default_duties";--> statement-breakpoint
ALTER TABLE "issues" ADD COLUMN "tester_id" uuid;--> statement-breakpoint
ALTER TABLE "issues" ADD COLUMN "releaser_id" uuid;--> statement-breakpoint
ALTER TABLE "project_role_settings" ADD CONSTRAINT "project_role_settings_tenant_id_project_id_projects_tenant_id_id_fk" FOREIGN KEY ("tenant_id","project_id") REFERENCES "public"."projects"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issues" ADD CONSTRAINT "issues_tenant_id_tester_id_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","tester_id") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issues" ADD CONSTRAINT "issues_tenant_id_releaser_id_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","releaser_id") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memberships" ADD CONSTRAINT "membership_duties" CHECK ("memberships"."duties" <@ array['executor','reviewer','tester','acceptor','releaser','backup']::text[]);--> statement-breakpoint
ALTER TABLE "positions" ADD CONSTRAINT "position_default_duties" CHECK ("positions"."default_duties" <@ array['executor','reviewer','tester','acceptor','releaser','backup']::text[]);