CREATE TABLE "access_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"client_id" text,
	"access" text NOT NULL,
	"token_hash" text NOT NULL,
	"prefix" text NOT NULL,
	"expires_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "access_tokens_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "access_tokens_kind" CHECK (("access_tokens"."kind" = 'personal' and "access_tokens"."client_id" is null) or ("access_tokens"."kind" = 'oauth' and "access_tokens"."client_id" is not null)),
	CONSTRAINT "access_tokens_access" CHECK ("access_tokens"."access" in ('read','write'))
);
--> statement-breakpoint
CREATE TABLE "mcp_tool_calls" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"token_id" uuid NOT NULL,
	"tool" text NOT NULL,
	"risk" text NOT NULL,
	"counted" boolean NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "oauth_authorization_codes" (
	"code_hash" text PRIMARY KEY NOT NULL,
	"client_id" text NOT NULL,
	"tenant_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"redirect_uri" text NOT NULL,
	"code_challenge" text NOT NULL,
	"access" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "oauth_authorization_codes_access" CHECK ("oauth_authorization_codes"."access" in ('read','write'))
);
--> statement-breakpoint
CREATE TABLE "oauth_clients" (
	"client_id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"redirect_uris" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agent_policies" DROP CONSTRAINT "agent_policies_channels";--> statement-breakpoint
ALTER TABLE "command_activities" DROP CONSTRAINT "command_activity_via";--> statement-breakpoint
ALTER TABLE "issue_status_changes" DROP CONSTRAINT "issue_status_change_via";--> statement-breakpoint
ALTER TABLE "command_activities" ADD COLUMN "client_name" text;--> statement-breakpoint
ALTER TABLE "command_activities" ADD COLUMN "access_token_id" uuid;--> statement-breakpoint
ALTER TABLE "access_tokens" ADD CONSTRAINT "access_tokens_tenant_id_person_id_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","person_id") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_tool_calls" ADD CONSTRAINT "mcp_tool_calls_token_id_access_tokens_id_fk" FOREIGN KEY ("token_id") REFERENCES "public"."access_tokens"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_authorization_codes" ADD CONSTRAINT "oauth_authorization_codes_client_id_oauth_clients_client_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."oauth_clients"("client_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_authorization_codes" ADD CONSTRAINT "oauth_authorization_codes_tenant_id_person_id_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","person_id") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "access_tokens_person_idx" ON "access_tokens" USING btree ("tenant_id","person_id","created_at");--> statement-breakpoint
CREATE INDEX "mcp_tool_calls_person_idx" ON "mcp_tool_calls" USING btree ("tenant_id","person_id","created_at");--> statement-breakpoint
ALTER TABLE "agent_policies" ADD CONSTRAINT "agent_policies_channels" CHECK ("agent_policies"."channels" <@ array['web','feishu','mcp']::text[]);--> statement-breakpoint
ALTER TABLE "command_activities" ADD CONSTRAINT "command_activity_client" CHECK (("command_activities"."via" = 'mcp') = ("command_activities"."client_name" is not null and "command_activities"."access_token_id" is not null));--> statement-breakpoint
ALTER TABLE "command_activities" ADD CONSTRAINT "command_activity_via" CHECK (("command_activities"."via" in ('ui','automation','mcp') and "command_activities"."run_id" is null) or ("command_activities"."via" = 'agent' and "command_activities"."run_id" is not null));--> statement-breakpoint
ALTER TABLE "issue_status_changes" ADD CONSTRAINT "issue_status_change_via" CHECK ("issue_status_changes"."via" in ('ui','agent','automation','mcp','webhook','system'));