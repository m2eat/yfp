CREATE TABLE "agent_management_actions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"policy_id" uuid,
	"dedupe_key" text NOT NULL,
	"source" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"kind" text NOT NULL,
	"severity" text NOT NULL,
	"title" text NOT NULL,
	"explanation" text NOT NULL,
	"object_type" text NOT NULL,
	"object_id" uuid NOT NULL,
	"object_version" integer,
	"owner_id" uuid,
	"next_check_at" timestamp with time zone,
	"action_urls" jsonb NOT NULL,
	"evidence" jsonb NOT NULL,
	"row_version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_management_actions_tenant_id_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "agent_management_action_version" CHECK ("agent_management_actions"."row_version" > 0),
	CONSTRAINT "agent_management_action_status" CHECK ("agent_management_actions"."status" in ('open','waiting','resolved','dismissed')),
	CONSTRAINT "agent_management_action_source" CHECK ("agent_management_actions"."source" in ('rule','model')),
	CONSTRAINT "agent_management_action_kind" CHECK ("agent_management_actions"."kind" in ('overdue','blocked','unassigned','intake','review','capacity','dependency','report')),
	CONSTRAINT "agent_management_action_severity" CHECK ("agent_management_actions"."severity" in ('low','medium','high','critical')),
	CONSTRAINT "agent_management_action_object_type" CHECK ("agent_management_actions"."object_type" in ('issue','intake','report','project'))
);
--> statement-breakpoint
CREATE TABLE "agent_management_policies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"analysis_granted" boolean DEFAULT false NOT NULL,
	"interval_minutes" integer DEFAULT 60 NOT NULL,
	"cooldown_minutes" integer DEFAULT 30 NOT NULL,
	"analysis_budget_usd" double precision,
	"next_scan_at" timestamp with time zone,
	"last_scanned_at" timestamp with time zone,
	"last_analysis_at" timestamp with time zone,
	"last_analysis_status" text DEFAULT 'disabled' NOT NULL,
	"last_analysis_run_id" uuid,
	"last_analysis_fingerprint" text,
	"last_event_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_management_policies_tenant_id_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "agent_management_policies_tenant_id_project_id_actor_id_unique" UNIQUE("tenant_id","project_id","actor_id"),
	CONSTRAINT "agent_management_policy_version" CHECK ("agent_management_policies"."version" > 0),
	CONSTRAINT "agent_management_policy_interval" CHECK ("agent_management_policies"."interval_minutes" between 5 and 1440),
	CONSTRAINT "agent_management_policy_cooldown" CHECK ("agent_management_policies"."cooldown_minutes" between 1 and 1440),
	CONSTRAINT "agent_management_policy_budget" CHECK ("agent_management_policies"."analysis_budget_usd" is null or "agent_management_policies"."analysis_budget_usd" > 0 and "agent_management_policies"."analysis_budget_usd" <= 1000),
	CONSTRAINT "agent_management_policy_grant" CHECK (not "agent_management_policies"."analysis_granted" or "agent_management_policies"."enabled"),
	CONSTRAINT "agent_management_policy_analysis_status" CHECK ("agent_management_policies"."last_analysis_status" in ('disabled','not_granted','ready','queued','unavailable','completed','failed'))
);
--> statement-breakpoint
CREATE TABLE "agent_run_inputs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"content" text NOT NULL,
	"client_message_id" uuid NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"consumed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_run_inputs_tenant_id_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "agent_run_inputs_tenant_id_run_id_client_message_id_unique" UNIQUE("tenant_id","run_id","client_message_id"),
	CONSTRAINT "agent_run_inputs_kind" CHECK ("agent_run_inputs"."kind" in ('steer','follow_up')),
	CONSTRAINT "agent_run_inputs_status" CHECK ("agent_run_inputs"."status" in ('queued','consumed','cancelled'))
);
--> statement-breakpoint
CREATE TABLE "agent_session_compactions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"created_by" uuid NOT NULL,
	"source_through_message_id" uuid NOT NULL,
	"source_message_count" integer NOT NULL,
	"source_refs" jsonb NOT NULL,
	"summary" text NOT NULL,
	"token_count" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_session_compactions_tenant_id_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "agent_session_compactions_source_count" CHECK ("agent_session_compactions"."source_message_count" > 0),
	CONSTRAINT "agent_session_compactions_token_count" CHECK ("agent_session_compactions"."token_count" > 0)
);
--> statement-breakpoint
CREATE TABLE "agent_transcript_entries" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"payload" jsonb NOT NULL,
	"token_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_transcript_entries_kind" CHECK ("agent_transcript_entries"."kind" in ('provider_state','summary','tool')),
	CONSTRAINT "agent_transcript_entries_token_count" CHECK ("agent_transcript_entries"."token_count" >= 0)
);
--> statement-breakpoint
CREATE TABLE "assistant_settings" (
	"tenant_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"instructions" text DEFAULT '' NOT NULL,
	"style_prompt" text DEFAULT '' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "assistant_settings_tenant_id_person_id_pk" PRIMARY KEY("tenant_id","person_id"),
	CONSTRAINT "assistant_settings_version" CHECK ("assistant_settings"."version" > 0)
);
--> statement-breakpoint
ALTER TABLE "agent_run_links" ADD COLUMN "prompt_snapshot" jsonb;--> statement-breakpoint
ALTER TABLE "agent_run_links" ADD COLUMN "usage" jsonb;--> statement-breakpoint
ALTER TABLE "agent_run_links" ADD COLUMN "end_reason" text;--> statement-breakpoint
ALTER TABLE "assistant_models" ADD COLUMN "api" text DEFAULT 'openai-responses' NOT NULL;--> statement-breakpoint
ALTER TABLE "assistant_models" ADD COLUMN "context_window" integer DEFAULT 128000 NOT NULL;--> statement-breakpoint
ALTER TABLE "assistant_models" ADD COLUMN "max_output_tokens" integer DEFAULT 4096 NOT NULL;--> statement-breakpoint
ALTER TABLE "assistant_models" ADD COLUMN "reasoning" text DEFAULT 'default' NOT NULL;--> statement-breakpoint
ALTER TABLE "assistant_models" ADD COLUMN "max_steps" integer DEFAULT 8 NOT NULL;--> statement-breakpoint
ALTER TABLE "assistant_models" ADD COLUMN "timeout_ms" integer DEFAULT 90000 NOT NULL;--> statement-breakpoint
ALTER TABLE "assistant_models" ADD COLUMN "context_strategy" text DEFAULT 'summary' NOT NULL;--> statement-breakpoint
ALTER TABLE "assistant_models" ADD COLUMN "compression_threshold" double precision DEFAULT 0.75 NOT NULL;--> statement-breakpoint
ALTER TABLE "assistant_models" ADD COLUMN "max_cost_usd" double precision;--> statement-breakpoint
UPDATE "assistant_models"
SET "api" = CASE "provider"
  WHEN 'openai-compatible' THEN 'openai-completions'
  WHEN 'anthropic' THEN 'anthropic-messages'
  WHEN 'google' THEN 'google-generative-ai'
  ELSE 'openai-responses'
END;--> statement-breakpoint
UPDATE "agent_run_links"
SET "model_config" = jsonb_build_object(
  'api', CASE "model_config"->>'provider'
    WHEN 'openai-compatible' THEN 'openai-completions'
    WHEN 'anthropic' THEN 'anthropic-messages'
    WHEN 'google' THEN 'google-generative-ai'
    ELSE 'openai-responses'
  END,
  'contextWindow', 128000,
  'maxOutputTokens', 800,
  'reasoning', 'default',
  'maxSteps', 6,
  'timeoutMs', 90000,
  'contextStrategy', 'summary',
  'compressionThreshold', 0.75,
  'maxCostUsd', NULL
) || "model_config"
WHERE "model_config" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_management_actions" ADD CONSTRAINT "agent_management_actions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_management_actions" ADD CONSTRAINT "agent_management_actions_tenant_id_project_id_projects_tenant_id_id_fk" FOREIGN KEY ("tenant_id","project_id") REFERENCES "public"."projects"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_management_actions" ADD CONSTRAINT "agent_management_actions_tenant_id_policy_id_agent_management_policies_tenant_id_id_fk" FOREIGN KEY ("tenant_id","policy_id") REFERENCES "public"."agent_management_policies"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_management_actions" ADD CONSTRAINT "agent_management_actions_tenant_id_owner_id_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","owner_id") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_management_policies" ADD CONSTRAINT "agent_management_policies_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_management_policies" ADD CONSTRAINT "agent_management_policies_tenant_id_project_id_projects_tenant_id_id_fk" FOREIGN KEY ("tenant_id","project_id") REFERENCES "public"."projects"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_management_policies" ADD CONSTRAINT "agent_management_policies_tenant_id_actor_id_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","actor_id") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_management_policies" ADD CONSTRAINT "agent_management_policies_tenant_id_last_analysis_run_id_runs_tenant_id_id_fk" FOREIGN KEY ("tenant_id","last_analysis_run_id") REFERENCES "public"."runs"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_run_inputs" ADD CONSTRAINT "agent_run_inputs_tenant_id_run_id_runs_tenant_id_id_fk" FOREIGN KEY ("tenant_id","run_id") REFERENCES "public"."runs"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_session_compactions" ADD CONSTRAINT "agent_session_compactions_tenant_id_session_id_agent_sessions_tenant_id_id_fk" FOREIGN KEY ("tenant_id","session_id") REFERENCES "public"."agent_sessions"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_session_compactions" ADD CONSTRAINT "agent_session_compactions_tenant_id_created_by_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","created_by") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_session_compactions" ADD CONSTRAINT "agent_session_compactions_tenant_id_source_through_message_id_agent_messages_tenant_id_id_fk" FOREIGN KEY ("tenant_id","source_through_message_id") REFERENCES "public"."agent_messages"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_transcript_entries" ADD CONSTRAINT "agent_transcript_entries_tenant_id_session_id_agent_sessions_tenant_id_id_fk" FOREIGN KEY ("tenant_id","session_id") REFERENCES "public"."agent_sessions"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_transcript_entries" ADD CONSTRAINT "agent_transcript_entries_tenant_id_run_id_runs_tenant_id_id_fk" FOREIGN KEY ("tenant_id","run_id") REFERENCES "public"."runs"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assistant_settings" ADD CONSTRAINT "assistant_settings_tenant_id_person_id_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","person_id") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_management_action_dedupe_idx" ON "agent_management_actions" USING btree ("tenant_id","project_id","dedupe_key");--> statement-breakpoint
CREATE INDEX "agent_management_action_project_status_idx" ON "agent_management_actions" USING btree ("tenant_id","project_id","status","severity");--> statement-breakpoint
CREATE INDEX "agent_management_action_next_check_idx" ON "agent_management_actions" USING btree ("tenant_id","next_check_at");--> statement-breakpoint
CREATE INDEX "agent_management_policy_due_idx" ON "agent_management_policies" USING btree ("enabled","next_scan_at");--> statement-breakpoint
CREATE INDEX "agent_run_inputs_queue_idx" ON "agent_run_inputs" USING btree ("tenant_id","run_id","status","created_at");--> statement-breakpoint
CREATE INDEX "agent_session_compactions_latest_idx" ON "agent_session_compactions" USING btree ("tenant_id","session_id","created_at");--> statement-breakpoint
CREATE INDEX "agent_transcript_entries_session_idx" ON "agent_transcript_entries" USING btree ("tenant_id","session_id","id");--> statement-breakpoint
CREATE INDEX "agent_transcript_entries_run_idx" ON "agent_transcript_entries" USING btree ("tenant_id","run_id","id");--> statement-breakpoint
ALTER TABLE "assistant_models" ADD CONSTRAINT "assistant_models_api" CHECK ("assistant_models"."api" in ('openai-responses','openai-completions','anthropic-messages','google-generative-ai'));--> statement-breakpoint
ALTER TABLE "assistant_models" ADD CONSTRAINT "assistant_models_context_window" CHECK ("assistant_models"."context_window" between 2048 and 2000000);--> statement-breakpoint
ALTER TABLE "assistant_models" ADD CONSTRAINT "assistant_models_max_output_tokens" CHECK ("assistant_models"."max_output_tokens" between 1 and 200000);--> statement-breakpoint
ALTER TABLE "assistant_models" ADD CONSTRAINT "assistant_models_reasoning" CHECK ("assistant_models"."reasoning" in ('default','off','minimal','low','medium','high','xhigh','max'));--> statement-breakpoint
ALTER TABLE "assistant_models" ADD CONSTRAINT "assistant_models_max_steps" CHECK ("assistant_models"."max_steps" between 1 and 100);--> statement-breakpoint
ALTER TABLE "assistant_models" ADD CONSTRAINT "assistant_models_timeout" CHECK ("assistant_models"."timeout_ms" between 1000 and 600000);--> statement-breakpoint
ALTER TABLE "assistant_models" ADD CONSTRAINT "assistant_models_context_strategy" CHECK ("assistant_models"."context_strategy" in ('summary','truncate'));--> statement-breakpoint
ALTER TABLE "assistant_models" ADD CONSTRAINT "assistant_models_compression_threshold" CHECK ("assistant_models"."compression_threshold" between 0.1 and 0.95);--> statement-breakpoint
ALTER TABLE "assistant_models" ADD CONSTRAINT "assistant_models_max_cost" CHECK ("assistant_models"."max_cost_usd" is null or "assistant_models"."max_cost_usd" > 0 and "assistant_models"."max_cost_usd" <= 10000);