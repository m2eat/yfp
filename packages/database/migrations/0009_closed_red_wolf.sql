CREATE TABLE "assistant_models" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"provider" text NOT NULL,
	"model_id" text NOT NULL,
	"base_url" text,
	"api_key_encrypted" text NOT NULL,
	"supports_images" boolean DEFAULT false NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "assistant_models_tenant_id_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "assistant_models_tenant_id_name_unique" UNIQUE("tenant_id","name"),
	CONSTRAINT "assistant_models_provider" CHECK ("assistant_models"."provider" in ('openai','openai-compatible','anthropic','google')),
	CONSTRAINT "assistant_models_version" CHECK ("assistant_models"."version" > 0),
	CONSTRAINT "assistant_models_default_enabled" CHECK (not "assistant_models"."is_default" or "assistant_models"."enabled")
);
--> statement-breakpoint
ALTER TABLE "agent_messages" ADD COLUMN "images" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_messages" ADD COLUMN "model_id" uuid;--> statement-breakpoint
ALTER TABLE "agent_run_links" ADD COLUMN "model_id" uuid;--> statement-breakpoint
ALTER TABLE "agent_run_links" ADD COLUMN "model_config" jsonb;--> statement-breakpoint
ALTER TABLE "agent_sessions" ADD COLUMN "model_id" uuid;--> statement-breakpoint
ALTER TABLE "assistant_models" ADD CONSTRAINT "assistant_models_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "assistant_models_default_idx" ON "assistant_models" USING btree ("tenant_id") WHERE "assistant_models"."is_default";--> statement-breakpoint
CREATE INDEX "assistant_models_enabled_idx" ON "assistant_models" USING btree ("tenant_id","enabled","name");--> statement-breakpoint
ALTER TABLE "agent_messages" ADD CONSTRAINT "agent_messages_tenant_id_model_id_assistant_models_tenant_id_id_fk" FOREIGN KEY ("tenant_id","model_id") REFERENCES "public"."assistant_models"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_run_links" ADD CONSTRAINT "agent_run_links_tenant_id_model_id_assistant_models_tenant_id_id_fk" FOREIGN KEY ("tenant_id","model_id") REFERENCES "public"."assistant_models"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_sessions" ADD CONSTRAINT "agent_sessions_tenant_id_model_id_assistant_models_tenant_id_id_fk" FOREIGN KEY ("tenant_id","model_id") REFERENCES "public"."assistant_models"("tenant_id","id") ON DELETE no action ON UPDATE no action;