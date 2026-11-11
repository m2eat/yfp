CREATE TABLE "scheduled_job_settings" (
	"tenant_id" uuid NOT NULL,
	"key" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"hour" integer,
	"row_version" integer DEFAULT 1 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "scheduled_job_settings_tenant_id_key_pk" PRIMARY KEY("tenant_id","key"),
	CONSTRAINT "scheduled_job_settings_hour" CHECK ("scheduled_job_settings"."hour" is null or "scheduled_job_settings"."hour" between 0 and 23)
);
--> statement-breakpoint
CREATE TABLE "scheduled_job_ticks" (
	"key" text PRIMARY KEY NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone,
	"status" text NOT NULL,
	"detail" text DEFAULT '' NOT NULL,
	"error" text,
	"consecutive_failures" integer DEFAULT 0 NOT NULL,
	"last_succeeded_at" timestamp with time zone,
	CONSTRAINT "scheduled_job_ticks_status" CHECK ("scheduled_job_ticks"."status" in ('running','succeeded','failed'))
);
--> statement-breakpoint
ALTER TABLE "scheduled_job_settings" ADD CONSTRAINT "scheduled_job_settings_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;