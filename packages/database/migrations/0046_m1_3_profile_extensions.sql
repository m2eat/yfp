CREATE TABLE "person_code_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"platform" text NOT NULL,
	"host" text NOT NULL,
	"username" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "person_code_accounts_tenant_id_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "person_code_account_platform" CHECK ("person_code_accounts"."platform" in ('github','gitlab','gitea'))
);
--> statement-breakpoint
ALTER TABLE "people" ADD COLUMN "skill_levels" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "people" ADD COLUMN "weekly_hours" double precision;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "default_weekly_hours" double precision DEFAULT 40 NOT NULL;--> statement-breakpoint
ALTER TABLE "person_code_accounts" ADD CONSTRAINT "person_code_accounts_tenant_id_person_id_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","person_id") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "person_code_accounts_identity_idx" ON "person_code_accounts" USING btree ("tenant_id","platform","host",lower("username"));--> statement-breakpoint
CREATE INDEX "person_code_accounts_person_idx" ON "person_code_accounts" USING btree ("tenant_id","person_id");--> statement-breakpoint
ALTER TABLE "people" ADD CONSTRAINT "people_skill_levels" CHECK (jsonb_typeof("people"."skill_levels") = 'object');--> statement-breakpoint
ALTER TABLE "people" ADD CONSTRAINT "people_weekly_hours" CHECK ("people"."weekly_hours" is null or "people"."weekly_hours" between 0 and 168);--> statement-breakpoint
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_default_weekly_hours" CHECK ("tenants"."default_weekly_hours" between 0 and 168);