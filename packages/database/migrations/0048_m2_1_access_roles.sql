CREATE TABLE "access_role_members" (
	"tenant_id" uuid NOT NULL,
	"role_key" text NOT NULL,
	"person_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "access_role_members_tenant_id_role_key_person_id_pk" PRIMARY KEY("tenant_id","role_key","person_id")
);
--> statement-breakpoint
CREATE TABLE "access_roles" (
	"tenant_id" uuid NOT NULL,
	"key" text NOT NULL,
	"name" text DEFAULT '' NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"capabilities" text[] DEFAULT '{}'::text[] NOT NULL,
	"archived" boolean DEFAULT false NOT NULL,
	"row_version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "access_roles_tenant_id_key_pk" PRIMARY KEY("tenant_id","key"),
	CONSTRAINT "access_roles_key" CHECK (length("access_roles"."key") between 1 and 80)
);
--> statement-breakpoint
ALTER TABLE "access_role_members" ADD CONSTRAINT "access_role_members_tenant_id_role_key_access_roles_tenant_id_key_fk" FOREIGN KEY ("tenant_id","role_key") REFERENCES "public"."access_roles"("tenant_id","key") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_role_members" ADD CONSTRAINT "access_role_members_tenant_id_person_id_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","person_id") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_roles" ADD CONSTRAINT "access_roles_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "access_role_members_person_idx" ON "access_role_members" USING btree ("tenant_id","person_id");