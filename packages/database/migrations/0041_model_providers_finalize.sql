ALTER TABLE "assistant_models" DROP CONSTRAINT "assistant_models_provider";--> statement-breakpoint
ALTER TABLE "assistant_models" ALTER COLUMN "provider_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "assistant_models" DROP COLUMN "provider";--> statement-breakpoint
ALTER TABLE "assistant_models" DROP COLUMN "base_url";--> statement-breakpoint
ALTER TABLE "assistant_models" DROP COLUMN "api_key_encrypted";