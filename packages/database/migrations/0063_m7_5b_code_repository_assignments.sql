CREATE TABLE "code_repository_assignments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"instance_id" uuid NOT NULL,
	"repository" text NOT NULL,
	"project_id" uuid NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "code_repository_assignment_repository" CHECK (length("code_repository_assignments"."repository") between 1 and 500)
);
--> statement-breakpoint
ALTER TABLE "code_repository_assignments" ADD CONSTRAINT "code_repository_assignments_instance_fk" FOREIGN KEY ("tenant_id","instance_id") REFERENCES "public"."code_platform_instances"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_repository_assignments" ADD CONSTRAINT "code_repository_assignments_project_fk" FOREIGN KEY ("tenant_id","project_id") REFERENCES "public"."projects"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_repository_assignments" ADD CONSTRAINT "code_repository_assignments_creator_fk" FOREIGN KEY ("tenant_id","created_by") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "code_repository_assignments_identity" ON "code_repository_assignments" USING btree ("tenant_id","instance_id","project_id",lower("repository"));--> statement-breakpoint
CREATE INDEX "code_repository_assignments_project_idx" ON "code_repository_assignments" USING btree ("tenant_id","project_id");