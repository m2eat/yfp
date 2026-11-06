ALTER TABLE "assistant_models" DROP CONSTRAINT "assistant_models_context_strategy";--> statement-breakpoint
ALTER TABLE "agent_session_compactions" ADD COLUMN "native" jsonb;--> statement-breakpoint
ALTER TABLE "assistant_models" ADD CONSTRAINT "assistant_models_context_strategy" CHECK ("assistant_models"."context_strategy" in ('summary','truncate','native'));