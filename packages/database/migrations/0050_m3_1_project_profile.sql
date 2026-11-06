ALTER TABLE "projects" ADD COLUMN "status" text DEFAULT 'active' NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "lead_id" uuid;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "start_date" date;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "end_date" date;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "goal" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_tenant_id_lead_id_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","lead_id") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "project_status" CHECK ("projects"."status" in ('planning','active','paused'));--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "project_dates" CHECK ("projects"."start_date" is null or "projects"."end_date" is null or "projects"."start_date" <= "projects"."end_date");