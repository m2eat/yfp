CREATE TABLE "assistant_model_providers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"catalog_id" text,
	"base_url" text,
	"api_key_encrypted" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "assistant_model_providers_tenant_id_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "assistant_model_providers_tenant_id_name_unique" UNIQUE("tenant_id","name"),
	CONSTRAINT "assistant_model_providers_kind" CHECK ("assistant_model_providers"."kind" in ('openai','openai-compatible','anthropic','google')),
	CONSTRAINT "assistant_model_providers_version" CHECK ("assistant_model_providers"."version" > 0)
);
--> statement-breakpoint
ALTER TABLE "assistant_models" ADD COLUMN "provider_id" uuid;--> statement-breakpoint
ALTER TABLE "assistant_models" ADD COLUMN "catalog_model_id" text;--> statement-breakpoint
-- Each existing model becomes its own provider carrying the endpoint and credential it used.
INSERT INTO "assistant_model_providers" ("id","tenant_id","name","kind","base_url","api_key_encrypted","created_at","updated_at")
SELECT "id","tenant_id","name","provider","base_url","api_key_encrypted","created_at","updated_at" FROM "assistant_models";--> statement-breakpoint
UPDATE "assistant_models" SET "provider_id" = "id";--> statement-breakpoint
ALTER TABLE "assistant_model_providers" ADD CONSTRAINT "assistant_model_providers_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assistant_models" ADD CONSTRAINT "assistant_models_tenant_id_provider_id_assistant_model_providers_tenant_id_id_fk" FOREIGN KEY ("tenant_id","provider_id") REFERENCES "public"."assistant_model_providers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assistant_models" ADD CONSTRAINT "assistant_models_provider_model_unique" UNIQUE("tenant_id","provider_id","model_id");