CREATE TABLE "agent_policies" (
	"tenant_id" uuid NOT NULL,
	"subject_type" text NOT NULL,
	"subject_key" text NOT NULL,
	"enabled" boolean NOT NULL,
	"model_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"daily_runs" integer,
	"monthly_runs" integer,
	"daily_cost_usd" double precision,
	"monthly_cost_usd" double precision,
	"scopes" text[] NOT NULL,
	"tool_domains" text[] DEFAULT '{}'::text[] NOT NULL,
	"max_risk" text NOT NULL,
	"channels" text[] NOT NULL,
	"allow_automation" boolean DEFAULT false NOT NULL,
	"row_version" integer DEFAULT 1 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_policies_tenant_id_subject_type_subject_key_pk" PRIMARY KEY("tenant_id","subject_type","subject_key"),
	CONSTRAINT "agent_policies_subject" CHECK ("agent_policies"."subject_type" in ('role','person')),
	CONSTRAINT "agent_policies_risk" CHECK ("agent_policies"."max_risk" in ('read','direct','confirm')),
	CONSTRAINT "agent_policies_scopes" CHECK ("agent_policies"."scopes" <@ array['personal','project','team']::text[] and cardinality("agent_policies"."scopes") > 0),
	CONSTRAINT "agent_policies_channels" CHECK ("agent_policies"."channels" <@ array['web','feishu']::text[])
);
--> statement-breakpoint
ALTER TABLE "agent_policies" ADD CONSTRAINT "agent_policies_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;