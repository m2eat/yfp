CREATE TABLE "departments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"app_id" text NOT NULL,
	"feishu_department_id" text NOT NULL,
	"name" text NOT NULL,
	"parent_id" uuid,
	"leader_id" uuid,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "departments_tenant_id_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "departments_tenant_id_app_id_feishu_department_id_unique" UNIQUE("tenant_id","app_id","feishu_department_id"),
	CONSTRAINT "department_parent_not_self" CHECK ("departments"."parent_id" is null or "departments"."parent_id" <> "departments"."id")
);
--> statement-breakpoint
ALTER TABLE "directory_profiles" ADD COLUMN "leader_user_id" text;--> statement-breakpoint
ALTER TABLE "people" ADD COLUMN "department_id" uuid;--> statement-breakpoint
ALTER TABLE "people" ADD COLUMN "manager_id" uuid;--> statement-breakpoint
ALTER TABLE "people" ADD COLUMN "manager_source" text;--> statement-breakpoint
ALTER TABLE "departments" ADD CONSTRAINT "departments_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "departments" ADD CONSTRAINT "departments_tenant_id_parent_id_departments_tenant_id_id_fk" FOREIGN KEY ("tenant_id","parent_id") REFERENCES "public"."departments"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "departments" ADD CONSTRAINT "departments_tenant_id_leader_id_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","leader_id") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "departments_parent_idx" ON "departments" USING btree ("tenant_id","parent_id");--> statement-breakpoint
ALTER TABLE "people" ADD CONSTRAINT "people_tenant_id_manager_id_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","manager_id") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "people" ADD CONSTRAINT "people_tenant_id_department_id_departments_tenant_id_id_fk" FOREIGN KEY ("tenant_id","department_id") REFERENCES "public"."departments"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "people_manager_idx" ON "people" USING btree ("tenant_id","manager_id");--> statement-breakpoint
ALTER TABLE "people" ADD CONSTRAINT "people_manager_not_self" CHECK ("people"."manager_id" is null or "people"."manager_id" <> "people"."id");--> statement-breakpoint
ALTER TABLE "people" ADD CONSTRAINT "people_manager_source" CHECK ("people"."manager_source" is null or "people"."manager_source" in ('directory', 'manual'));