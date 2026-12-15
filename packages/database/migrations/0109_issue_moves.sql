-- Moving work items between projects: where each one left keeps finding it.
CREATE TABLE "issue_moves" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"issue_id" uuid NOT NULL,
	"from_project_id" uuid NOT NULL,
	"from_number" integer NOT NULL,
	"to_project_id" uuid NOT NULL,
	"to_number" integer NOT NULL,
	"moved_by" uuid NOT NULL,
	"moved_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "issue_moves_from_unique" UNIQUE("tenant_id","from_project_id","from_number"),
	CONSTRAINT "issue_move_projects" CHECK ("issue_moves"."from_project_id" <> "issue_moves"."to_project_id")
);
--> statement-breakpoint
ALTER TABLE "issue_moves" ADD CONSTRAINT "issue_moves_tenant_id_issue_id_issues_tenant_id_id_fk" FOREIGN KEY ("tenant_id","issue_id") REFERENCES "public"."issues"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_moves" ADD CONSTRAINT "issue_moves_tenant_id_from_project_id_projects_tenant_id_id_fk" FOREIGN KEY ("tenant_id","from_project_id") REFERENCES "public"."projects"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_moves" ADD CONSTRAINT "issue_moves_tenant_id_to_project_id_projects_tenant_id_id_fk" FOREIGN KEY ("tenant_id","to_project_id") REFERENCES "public"."projects"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_moves" ADD CONSTRAINT "issue_moves_tenant_id_moved_by_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","moved_by") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "issue_moves_issue_idx" ON "issue_moves" USING btree ("tenant_id","issue_id");