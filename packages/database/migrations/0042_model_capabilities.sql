ALTER TABLE "assistant_models" DROP CONSTRAINT "assistant_models_max_output_tokens";--> statement-breakpoint
ALTER TABLE "assistant_models" ADD COLUMN "max_input_tokens" integer;--> statement-breakpoint
ALTER TABLE "assistant_models" ADD COLUMN "reasoning_levels" jsonb;--> statement-breakpoint
ALTER TABLE "assistant_models" ADD COLUMN "modes" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "assistant_models" ADD COLUMN "mode" text;--> statement-breakpoint
ALTER TABLE "assistant_models" ADD COLUMN "cost" jsonb;--> statement-breakpoint
ALTER TABLE "assistant_models" ADD CONSTRAINT "assistant_models_max_input_tokens" CHECK ("assistant_models"."max_input_tokens" is null or "assistant_models"."max_input_tokens" between 1024 and 2000000);--> statement-breakpoint
ALTER TABLE "assistant_models" ADD CONSTRAINT "assistant_models_mode" CHECK ("assistant_models"."mode" is null or jsonb_exists("assistant_models"."modes", "assistant_models"."mode"));--> statement-breakpoint
ALTER TABLE "assistant_models" ADD CONSTRAINT "assistant_models_max_output_tokens" CHECK ("assistant_models"."max_output_tokens" between 1 and 2000000);