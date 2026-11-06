CREATE TABLE "agent_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"client_message_id" uuid,
	"role" text NOT NULL,
	"content" text NOT NULL,
	"source_refs" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_messages_tenant_id_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "agent_messages_tenant_id_session_id_client_message_id_unique" UNIQUE("tenant_id","session_id","client_message_id"),
	CONSTRAINT "agent_messages_role" CHECK ("agent_messages"."role" in ('user', 'assistant'))
);
--> statement-breakpoint
CREATE TABLE "agent_run_links" (
	"tenant_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"scope" jsonb NOT NULL,
	"scope_version" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_run_links_tenant_id_run_id_pk" PRIMARY KEY("tenant_id","run_id"),
	CONSTRAINT "agent_run_links_scope_version" CHECK ("agent_run_links"."scope_version" > 0)
);
--> statement-breakpoint
CREATE TABLE "agent_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"owner_id" uuid NOT NULL,
	"title" text NOT NULL,
	"scope" jsonb NOT NULL,
	"scope_version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_sessions_tenant_id_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "agent_sessions_scope_version" CHECK ("agent_sessions"."scope_version" > 0)
);
--> statement-breakpoint
CREATE TABLE "collaboration_audit_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"thread_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"action" text NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" uuid NOT NULL,
	"details" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "thread_attachments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"thread_id" uuid NOT NULL,
	"uploaded_by" uuid NOT NULL,
	"published_comment_id" uuid,
	"original_name" text NOT NULL,
	"declared_mime_type" text,
	"detected_mime_type" text,
	"byte_size" integer NOT NULL,
	"sha256" text,
	"object_key" text NOT NULL,
	"state" text DEFAULT 'pending' NOT NULL,
	"failure_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"uploaded_at" timestamp with time zone,
	"scanned_at" timestamp with time zone,
	CONSTRAINT "thread_attachments_tenant_id_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "thread_attachments_state" CHECK ("thread_attachments"."state" in ('pending','scanning','ready','rejected','failed')),
	CONSTRAINT "thread_attachments_size" CHECK ("thread_attachments"."byte_size" > 0)
);
--> statement-breakpoint
CREATE TABLE "thread_comment_revisions" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "thread_comment_revisions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"tenant_id" uuid NOT NULL,
	"comment_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"content" jsonb NOT NULL,
	"edited_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "thread_comment_revisions_unique" UNIQUE("tenant_id","comment_id","revision")
);
--> statement-breakpoint
CREATE TABLE "thread_comments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"thread_id" uuid NOT NULL,
	"parent_id" uuid,
	"author_id" uuid NOT NULL,
	"content" jsonb NOT NULL,
	"content_hash" text NOT NULL,
	"publication_key" uuid NOT NULL,
	"row_version" integer DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone,
	"deleted_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "thread_comments_tenant_id_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "thread_comments_publication_key_unique" UNIQUE("tenant_id","author_id","publication_key")
);
--> statement-breakpoint
CREATE TABLE "thread_document_references" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"thread_id" uuid NOT NULL,
	"added_by" uuid NOT NULL,
	"kind" text NOT NULL,
	"canonical_url" text NOT NULL,
	"resource_id" text NOT NULL,
	"title" text,
	"source_authorized" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'unverified' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "thread_document_references_tenant_id_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "thread_document_references_resource_unique" UNIQUE("tenant_id","thread_id","kind","resource_id"),
	CONSTRAINT "thread_document_references_status" CHECK ("thread_document_references"."status" in ('linked','unverified','restricted'))
);
--> statement-breakpoint
CREATE TABLE "thread_subscriptions" (
	"tenant_id" uuid NOT NULL,
	"thread_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "thread_subscriptions_tenant_id_thread_id_person_id_pk" PRIMARY KEY("tenant_id","thread_id","person_id")
);
--> statement-breakpoint
CREATE TABLE "threads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"object_type" text NOT NULL,
	"object_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "threads_tenant_id_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "threads_object_unique" UNIQUE("tenant_id","object_type","object_id"),
	CONSTRAINT "threads_object_type" CHECK ("threads"."object_type" in ('issue','requirement'))
);
--> statement-breakpoint
CREATE TABLE "directory_profiles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"provider_tenant_key" text NOT NULL,
	"app_id" text NOT NULL,
	"feishu_user_id" text NOT NULL,
	"open_id" text NOT NULL,
	"display_name" text NOT NULL,
	"job_title" text DEFAULT '' NOT NULL,
	"avatar_url" text,
	"department_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"employment_status" text DEFAULT 'unknown' NOT NULL,
	"source_updated_at" timestamp with time zone,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "directory_profiles_provider_tenant_key_app_id_feishu_user_id_unique" UNIQUE("provider_tenant_key","app_id","feishu_user_id"),
	CONSTRAINT "directory_profiles_tenant_id_person_id_app_id_unique" UNIQUE("tenant_id","person_id","app_id"),
	CONSTRAINT "directory_profile_employment_status" CHECK ("directory_profiles"."employment_status" in ('active','inactive','unknown'))
);
--> statement-breakpoint
CREATE TABLE "directory_sync_states" (
	"tenant_id" uuid PRIMARY KEY NOT NULL,
	"app_id" text,
	"status" text DEFAULT 'never' NOT NULL,
	"coverage_complete" boolean DEFAULT false NOT NULL,
	"scope_department_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"scope_user_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"observed_departments" integer DEFAULT 0 NOT NULL,
	"observed_users" integer DEFAULT 0 NOT NULL,
	"error" text,
	"last_attempt_at" timestamp with time zone,
	"last_success_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "directory_sync_status" CHECK ("directory_sync_states"."status" in ('never','queued','running','succeeded','incomplete','failed','not_configured'))
);
--> statement-breakpoint
CREATE TABLE "feishu_callback_events" (
	"event_id" text PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"operator_open_id" text NOT NULL,
	"delivery_id" uuid NOT NULL,
	"action" text NOT NULL,
	"object_id" uuid NOT NULL,
	"object_version" integer NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "feishu_callback_event_status" CHECK ("feishu_callback_events"."status" in ('queued','processing','accepted','rejected'))
);
--> statement-breakpoint
CREATE TABLE "feishu_chat_sync_states" (
	"tenant_id" uuid PRIMARY KEY NOT NULL,
	"app_id" text,
	"status" text DEFAULT 'never' NOT NULL,
	"error" text,
	"last_attempt_at" timestamp with time zone,
	"last_success_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "feishu_chat_sync_status" CHECK ("feishu_chat_sync_states"."status" in ('never','queued','running','succeeded','failed','not_configured'))
);
--> statement-breakpoint
CREATE TABLE "feishu_chats" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"app_id" text NOT NULL,
	"chat_id" text NOT NULL,
	"name" text NOT NULL,
	"chat_mode" text DEFAULT 'group' NOT NULL,
	"bot_visible" boolean DEFAULT true NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"last_verified_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "feishu_chats_tenant_id_app_id_chat_id_unique" UNIQUE("tenant_id","app_id","chat_id"),
	CONSTRAINT "feishu_chat_mode" CHECK ("feishu_chats"."chat_mode" in ('group','topic'))
);
--> statement-breakpoint
CREATE TABLE "notification_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"notification_id" uuid,
	"project_id" uuid NOT NULL,
	"event_key" text NOT NULL,
	"delivery_part" text DEFAULT 'message' NOT NULL,
	"initiated_by" uuid,
	"object_type" text,
	"object_id" uuid,
	"object_version" integer,
	"source_attachment_id" uuid,
	"target_type" text NOT NULL,
	"target_key" text NOT NULL,
	"target_person_id" uuid,
	"binding_id" uuid,
	"content" text NOT NULL,
	"content_hash" text NOT NULL,
	"action" text,
	"send_uuid" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"attempt_count" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone,
	"attempted_at" timestamp with time zone,
	"accepted_at" timestamp with time zone,
	"external_id" text,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notification_deliveries_tenant_id_event_key_target_type_target_key_delivery_part_unique" UNIQUE("tenant_id","event_key","target_type","target_key","delivery_part"),
	CONSTRAINT "notification_delivery_object_type" CHECK ("notification_deliveries"."object_type" is null or "notification_deliveries"."object_type" in ('issue','requirement','comment')),
	CONSTRAINT "notification_delivery_target_type" CHECK (("notification_deliveries"."target_type" = 'person' and "notification_deliveries"."target_person_id" is not null and "notification_deliveries"."binding_id" is null) or ("notification_deliveries"."target_type" = 'group' and "notification_deliveries"."target_person_id" is null and "notification_deliveries"."binding_id" is not null)),
	CONSTRAINT "notification_delivery_part" CHECK (("notification_deliveries"."delivery_part" = 'message' and "notification_deliveries"."source_attachment_id" is null) or ("notification_deliveries"."delivery_part" like 'attachment:%' and "notification_deliveries"."source_attachment_id" is not null and "notification_deliveries"."initiated_by" is not null and "notification_deliveries"."target_type" = 'person')),
	CONSTRAINT "notification_delivery_action" CHECK ("notification_deliveries"."action" is null or "notification_deliveries"."action" in ('open','respond_assignment','review')),
	CONSTRAINT "notification_delivery_status" CHECK ("notification_deliveries"."status" in ('queued','accepted','not_configured','failed','unknown_external','cancelled','expired')),
	CONSTRAINT "notification_delivery_hash" CHECK ("notification_deliveries"."content_hash" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "notification_delivery_uuid" CHECK (length("notification_deliveries"."send_uuid") between 1 and 50)
);
--> statement-breakpoint
CREATE TABLE "notification_previews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"created_by" uuid NOT NULL,
	"object_type" text NOT NULL,
	"object_id" uuid NOT NULL,
	"object_version" integer NOT NULL,
	"action" text,
	"content" text NOT NULL,
	"content_hash" text NOT NULL,
	"confirmation_hash" text NOT NULL,
	"attachment_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"attachment_names" text[] DEFAULT '{}'::text[] NOT NULL,
	"person_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"binding_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"confirmed_at" timestamp with time zone,
	"status" text DEFAULT 'ready' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notification_preview_object_type" CHECK ("notification_previews"."object_type" in ('issue','requirement','comment')),
	CONSTRAINT "notification_preview_action" CHECK ("notification_previews"."action" is null or "notification_previews"."action" in ('open','respond_assignment','review')),
	CONSTRAINT "notification_preview_status" CHECK ("notification_previews"."status" in ('ready','confirmed','expired','cancelled')),
	CONSTRAINT "notification_preview_attachments" CHECK (cardinality("notification_previews"."attachment_ids") = cardinality("notification_previews"."attachment_names") and cardinality("notification_previews"."attachment_ids") <= 10),
	CONSTRAINT "notification_preview_hashes" CHECK ("notification_previews"."content_hash" ~ '^[a-f0-9]{64}$' and "notification_previews"."confirmation_hash" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
CREATE TABLE "notification_target_rates" (
	"tenant_id" uuid NOT NULL,
	"target_type" text NOT NULL,
	"target_key" text NOT NULL,
	"available_at" timestamp with time zone NOT NULL,
	CONSTRAINT "notification_target_rates_tenant_id_target_type_target_key_pk" PRIMARY KEY("tenant_id","target_type","target_key"),
	CONSTRAINT "notification_target_rate_type" CHECK ("notification_target_rates"."target_type" in ('person','group'))
);
--> statement-breakpoint
CREATE TABLE "project_chat_bindings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"app_id" text NOT NULL,
	"chat_id" text NOT NULL,
	"purpose" text NOT NULL,
	"allowed_event_kinds" text[] NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_chat_bindings_tenant_id_project_id_chat_id_unique" UNIQUE("tenant_id","project_id","chat_id"),
	CONSTRAINT "project_chat_binding_purpose" CHECK ("project_chat_bindings"."purpose" in ('coordination','milestone','review')),
	CONSTRAINT "project_chat_binding_events" CHECK (array_length("project_chat_bindings"."allowed_event_kinds", 1) between 1 and 4 and "project_chat_bindings"."allowed_event_kinds" <@ array['milestone','review_requested','blocked','manual']::text[])
);
--> statement-breakpoint
CREATE TABLE "issue_commitments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"issue_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"week_start" date NOT NULL,
	"hours" double precision NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"planned_start" date,
	"planned_end" date,
	"state" text NOT NULL,
	"reason" text NOT NULL,
	"approved_by" uuid,
	"accepted_at" timestamp with time zone,
	"superseded_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "issue_commitments_tenant_id_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "issue_commitment_hours" CHECK ("issue_commitments"."hours" > 0 and "issue_commitments"."hours" <= 168),
	CONSTRAINT "issue_commitment_state" CHECK ("issue_commitments"."state" in ('pending_ack','committed','conflicted','superseded','cancelled'))
);
--> statement-breakpoint
CREATE TABLE "issue_dependencies" (
	"tenant_id" uuid NOT NULL,
	"issue_id" uuid NOT NULL,
	"depends_on_issue_id" uuid NOT NULL,
	"kind" text NOT NULL,
	CONSTRAINT "issue_dependencies_tenant_id_issue_id_depends_on_issue_id_pk" PRIMARY KEY("tenant_id","issue_id","depends_on_issue_id"),
	CONSTRAINT "issue_dependency_kind" CHECK ("issue_dependencies"."kind" in ('blocks','relates')),
	CONSTRAINT "issue_dependency_not_self" CHECK ("issue_dependencies"."issue_id" <> "issue_dependencies"."depends_on_issue_id")
);
--> statement-breakpoint
CREATE TABLE "issue_requirement_links" (
	"tenant_id" uuid NOT NULL,
	"issue_id" uuid NOT NULL,
	"requirement_id" uuid NOT NULL,
	"requirement_version_id" uuid NOT NULL,
	CONSTRAINT "issue_requirement_links_tenant_id_issue_id_requirement_version_id_pk" PRIMARY KEY("tenant_id","issue_id","requirement_version_id")
);
--> statement-breakpoint
CREATE TABLE "requirement_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"requirement_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"acceptance" text NOT NULL,
	"created_by" uuid NOT NULL,
	"approved_by" uuid,
	"approved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "requirement_versions_tenant_id_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "requirement_versions_tenant_id_requirement_id_version_unique" UNIQUE("tenant_id","requirement_id","version")
);
--> statement-breakpoint
CREATE TABLE "requirements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"title" text NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"acceptance" text DEFAULT '' NOT NULL,
	"owner_id" uuid NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"current_version_id" uuid,
	"row_version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "requirements_tenant_id_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "requirement_status" CHECK ("requirements"."status" in ('draft','review','approved','active','acceptance','done','cancelled'))
);
--> statement-breakpoint
CREATE TABLE "work_intakes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"title" text NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"requested_date" date,
	"created_by" uuid NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"issue_id" uuid,
	"response_note" text,
	"row_version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "work_intakes_tenant_id_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "work_intakes_tenant_id_issue_id_unique" UNIQUE("tenant_id","issue_id"),
	CONSTRAINT "work_intake_status" CHECK ("work_intakes"."status" in ('open','accepted','rejected','deferred'))
);
--> statement-breakpoint
ALTER TABLE "issues" DROP CONSTRAINT "issue_status";--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notification_status";--> statement-breakpoint
ALTER TABLE "issues" ALTER COLUMN "status" SET DEFAULT 'triage';--> statement-breakpoint
ALTER TABLE "notifications" ALTER COLUMN "issue_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "issues" ADD COLUMN "kind" text DEFAULT 'task' NOT NULL;--> statement-breakpoint
ALTER TABLE "issues" ADD COLUMN "reviewer_id" uuid;--> statement-breakpoint
ALTER TABLE "issues" ADD COLUMN "acceptor_id" uuid;--> statement-breakpoint
ALTER TABLE "issues" ADD COLUMN "planned_start" date;--> statement-breakpoint
ALTER TABLE "issues" ADD COLUMN "planned_end" date;--> statement-breakpoint
ALTER TABLE "issues" ADD COLUMN "blocked_reason" text;--> statement-breakpoint
ALTER TABLE "issues" ADD COLUMN "actual_started_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "issues" ADD COLUMN "actual_completed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "memberships" ADD COLUMN "include_descendants" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "memberships" ADD COLUMN "duties" text[] DEFAULT array['executor']::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "memberships" ADD COLUMN "responsible_modules" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "memberships" ADD COLUMN "accepting_work" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "memberships" ADD COLUMN "valid_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "project_id" uuid;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "requirement_id" uuid;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "comment_id" uuid;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "event_key" text;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "kind" text;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "read_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "parent_id" uuid;--> statement-breakpoint
-- Preserve the standing inbox and historical transport outcome before removing legacy columns.
-- The old schema did not record initiator/source version/read state: leave those facts unknown.
UPDATE "notifications" AS n
SET "project_id" = i."project_id", "event_key" = 'legacy:' || n."id"::text, "kind" = 'legacy'
FROM "issues" AS i WHERE i."tenant_id" = n."tenant_id" AND i."id" = n."issue_id";--> statement-breakpoint
ALTER TABLE "notifications" ALTER COLUMN "project_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "notifications" ALTER COLUMN "event_key" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "notifications" ALTER COLUMN "kind" SET NOT NULL;--> statement-breakpoint
INSERT INTO "notification_deliveries" (
  "id", "tenant_id", "notification_id", "project_id", "event_key",
  "object_type", "object_id", "target_type", "target_key", "target_person_id",
  "content", "content_hash", "send_uuid", "status", "external_id", "error", "created_at", "updated_at"
)
SELECT n."id", n."tenant_id", n."id", n."project_id", n."event_key",
  'issue', n."issue_id", 'person', n."person_id"::text, n."person_id",
  n."message", encode(sha256(convert_to(n."message", 'UTF8')), 'hex'), n."id"::text,
  CASE n."status" WHEN 'sent' THEN 'accepted' WHEN 'queued' THEN 'cancelled' ELSE n."status" END,
  n."external_id",
  CASE WHEN n."status" = 'queued'
    THEN concat_ws('；', n."error", '历史通知缺少原始发起人和对象版本，升级后不自动补发；站内通知仍保留。')
    ELSE n."error" END,
  n."created_at", n."updated_at"
FROM "notifications" AS n;--> statement-breakpoint
DO $$
BEGIN
  IF to_regclass('pgboss.job') IS NOT NULL THEN
    UPDATE pgboss.job
    SET state = 'cancelled', completed_on = now(),
        output = '{"reason":"legacy_notification_preserved_without_resend"}'::jsonb
    WHERE name = 'notification' AND data ? 'notificationId' AND state IN ('created', 'retry', 'active');
  END IF;
END $$;--> statement-breakpoint
ALTER TABLE "agent_messages" ADD CONSTRAINT "agent_messages_tenant_id_session_id_agent_sessions_tenant_id_id_fk" FOREIGN KEY ("tenant_id","session_id") REFERENCES "public"."agent_sessions"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_messages" ADD CONSTRAINT "agent_messages_tenant_id_run_id_runs_tenant_id_id_fk" FOREIGN KEY ("tenant_id","run_id") REFERENCES "public"."runs"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_run_links" ADD CONSTRAINT "agent_run_links_tenant_id_run_id_runs_tenant_id_id_fk" FOREIGN KEY ("tenant_id","run_id") REFERENCES "public"."runs"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_run_links" ADD CONSTRAINT "agent_run_links_tenant_id_session_id_agent_sessions_tenant_id_id_fk" FOREIGN KEY ("tenant_id","session_id") REFERENCES "public"."agent_sessions"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_sessions" ADD CONSTRAINT "agent_sessions_tenant_id_owner_id_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","owner_id") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collaboration_audit_events" ADD CONSTRAINT "collaboration_audit_events_tenant_id_thread_id_threads_tenant_id_id_fk" FOREIGN KEY ("tenant_id","thread_id") REFERENCES "public"."threads"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collaboration_audit_events" ADD CONSTRAINT "collaboration_audit_events_tenant_id_actor_id_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","actor_id") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "thread_attachments" ADD CONSTRAINT "thread_attachments_tenant_id_thread_id_threads_tenant_id_id_fk" FOREIGN KEY ("tenant_id","thread_id") REFERENCES "public"."threads"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "thread_attachments" ADD CONSTRAINT "thread_attachments_tenant_id_uploaded_by_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","uploaded_by") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "thread_attachments" ADD CONSTRAINT "thread_attachments_tenant_id_published_comment_id_thread_comments_tenant_id_id_fk" FOREIGN KEY ("tenant_id","published_comment_id") REFERENCES "public"."thread_comments"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "thread_comment_revisions" ADD CONSTRAINT "thread_comment_revisions_tenant_id_comment_id_thread_comments_tenant_id_id_fk" FOREIGN KEY ("tenant_id","comment_id") REFERENCES "public"."thread_comments"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "thread_comment_revisions" ADD CONSTRAINT "thread_comment_revisions_tenant_id_edited_by_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","edited_by") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "thread_comments" ADD CONSTRAINT "thread_comments_tenant_id_thread_id_threads_tenant_id_id_fk" FOREIGN KEY ("tenant_id","thread_id") REFERENCES "public"."threads"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "thread_comments" ADD CONSTRAINT "thread_comments_tenant_id_author_id_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","author_id") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "thread_comments" ADD CONSTRAINT "thread_comments_tenant_id_deleted_by_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","deleted_by") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "thread_document_references" ADD CONSTRAINT "thread_document_references_tenant_id_thread_id_threads_tenant_id_id_fk" FOREIGN KEY ("tenant_id","thread_id") REFERENCES "public"."threads"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "thread_document_references" ADD CONSTRAINT "thread_document_references_tenant_id_added_by_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","added_by") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "thread_subscriptions" ADD CONSTRAINT "thread_subscriptions_tenant_id_thread_id_threads_tenant_id_id_fk" FOREIGN KEY ("tenant_id","thread_id") REFERENCES "public"."threads"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "thread_subscriptions" ADD CONSTRAINT "thread_subscriptions_tenant_id_person_id_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","person_id") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "threads" ADD CONSTRAINT "threads_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "threads" ADD CONSTRAINT "threads_tenant_id_project_id_projects_tenant_id_id_fk" FOREIGN KEY ("tenant_id","project_id") REFERENCES "public"."projects"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "directory_profiles" ADD CONSTRAINT "directory_profiles_tenant_id_person_id_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","person_id") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "directory_sync_states" ADD CONSTRAINT "directory_sync_states_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feishu_callback_events" ADD CONSTRAINT "feishu_callback_events_delivery_id_notification_deliveries_id_fk" FOREIGN KEY ("delivery_id") REFERENCES "public"."notification_deliveries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feishu_callback_events" ADD CONSTRAINT "feishu_callback_events_tenant_id_person_id_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","person_id") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feishu_chat_sync_states" ADD CONSTRAINT "feishu_chat_sync_states_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feishu_chats" ADD CONSTRAINT "feishu_chats_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_deliveries_notification_id_notifications_id_fk" FOREIGN KEY ("notification_id") REFERENCES "public"."notifications"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_deliveries_tenant_id_project_id_projects_tenant_id_id_fk" FOREIGN KEY ("tenant_id","project_id") REFERENCES "public"."projects"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_deliveries_tenant_id_initiated_by_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","initiated_by") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_deliveries_tenant_id_target_person_id_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","target_person_id") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_deliveries_binding_id_project_chat_bindings_id_fk" FOREIGN KEY ("binding_id") REFERENCES "public"."project_chat_bindings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_previews" ADD CONSTRAINT "notification_previews_tenant_id_project_id_projects_tenant_id_id_fk" FOREIGN KEY ("tenant_id","project_id") REFERENCES "public"."projects"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_previews" ADD CONSTRAINT "notification_previews_tenant_id_created_by_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","created_by") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_chat_bindings" ADD CONSTRAINT "project_chat_bindings_tenant_id_project_id_projects_tenant_id_id_fk" FOREIGN KEY ("tenant_id","project_id") REFERENCES "public"."projects"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_chat_bindings" ADD CONSTRAINT "project_chat_bindings_tenant_id_created_by_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","created_by") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_chat_bindings" ADD CONSTRAINT "project_chat_bindings_tenant_id_app_id_chat_id_feishu_chats_tenant_id_app_id_chat_id_fk" FOREIGN KEY ("tenant_id","app_id","chat_id") REFERENCES "public"."feishu_chats"("tenant_id","app_id","chat_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_commitments" ADD CONSTRAINT "issue_commitments_tenant_id_issue_id_issues_tenant_id_id_fk" FOREIGN KEY ("tenant_id","issue_id") REFERENCES "public"."issues"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_commitments" ADD CONSTRAINT "issue_commitments_tenant_id_person_id_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","person_id") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_commitments" ADD CONSTRAINT "issue_commitments_tenant_id_approved_by_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","approved_by") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_dependencies" ADD CONSTRAINT "issue_dependencies_tenant_id_issue_id_issues_tenant_id_id_fk" FOREIGN KEY ("tenant_id","issue_id") REFERENCES "public"."issues"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_dependencies" ADD CONSTRAINT "issue_dependencies_tenant_id_depends_on_issue_id_issues_tenant_id_id_fk" FOREIGN KEY ("tenant_id","depends_on_issue_id") REFERENCES "public"."issues"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_requirement_links" ADD CONSTRAINT "issue_requirement_links_tenant_id_issue_id_issues_tenant_id_id_fk" FOREIGN KEY ("tenant_id","issue_id") REFERENCES "public"."issues"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_requirement_links" ADD CONSTRAINT "issue_requirement_links_tenant_id_requirement_id_requirements_tenant_id_id_fk" FOREIGN KEY ("tenant_id","requirement_id") REFERENCES "public"."requirements"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_requirement_links" ADD CONSTRAINT "issue_requirement_links_tenant_id_requirement_version_id_requirement_versions_tenant_id_id_fk" FOREIGN KEY ("tenant_id","requirement_version_id") REFERENCES "public"."requirement_versions"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "requirement_versions" ADD CONSTRAINT "requirement_versions_tenant_id_requirement_id_requirements_tenant_id_id_fk" FOREIGN KEY ("tenant_id","requirement_id") REFERENCES "public"."requirements"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "requirement_versions" ADD CONSTRAINT "requirement_versions_tenant_id_created_by_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","created_by") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "requirement_versions" ADD CONSTRAINT "requirement_versions_tenant_id_approved_by_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","approved_by") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "requirements" ADD CONSTRAINT "requirements_tenant_id_project_id_projects_tenant_id_id_fk" FOREIGN KEY ("tenant_id","project_id") REFERENCES "public"."projects"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "requirements" ADD CONSTRAINT "requirements_tenant_id_owner_id_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","owner_id") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_intakes" ADD CONSTRAINT "work_intakes_tenant_id_project_id_projects_tenant_id_id_fk" FOREIGN KEY ("tenant_id","project_id") REFERENCES "public"."projects"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_intakes" ADD CONSTRAINT "work_intakes_tenant_id_created_by_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","created_by") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_intakes" ADD CONSTRAINT "work_intakes_tenant_id_issue_id_issues_tenant_id_id_fk" FOREIGN KEY ("tenant_id","issue_id") REFERENCES "public"."issues"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_messages_session_created_idx" ON "agent_messages" USING btree ("tenant_id","session_id","created_at");--> statement-breakpoint
CREATE INDEX "agent_run_links_session_created_idx" ON "agent_run_links" USING btree ("tenant_id","session_id","created_at");--> statement-breakpoint
CREATE INDEX "agent_sessions_owner_updated_idx" ON "agent_sessions" USING btree ("tenant_id","owner_id","updated_at");--> statement-breakpoint
CREATE INDEX "collaboration_audit_thread_idx" ON "collaboration_audit_events" USING btree ("tenant_id","thread_id","created_at");--> statement-breakpoint
CREATE INDEX "thread_attachments_thread_idx" ON "thread_attachments" USING btree ("tenant_id","thread_id","state");--> statement-breakpoint
CREATE INDEX "thread_comments_timeline_idx" ON "thread_comments" USING btree ("tenant_id","thread_id","created_at","id");--> statement-breakpoint
CREATE INDEX "thread_comments_parent_idx" ON "thread_comments" USING btree ("tenant_id","thread_id","parent_id","created_at");--> statement-breakpoint
CREATE INDEX "threads_project_idx" ON "threads" USING btree ("tenant_id","project_id");--> statement-breakpoint
CREATE INDEX "feishu_callback_events_pending_idx" ON "feishu_callback_events" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "notification_deliveries_pending_idx" ON "notification_deliveries" USING btree ("status","next_attempt_at");--> statement-breakpoint
CREATE INDEX "issue_commitments_issue_idx" ON "issue_commitments" USING btree ("tenant_id","issue_id");--> statement-breakpoint
CREATE INDEX "issue_dependencies_source_idx" ON "issue_dependencies" USING btree ("tenant_id","issue_id");--> statement-breakpoint
CREATE INDEX "issue_requirement_requirement_idx" ON "issue_requirement_links" USING btree ("tenant_id","requirement_id");--> statement-breakpoint
CREATE INDEX "requirements_project_idx" ON "requirements" USING btree ("tenant_id","project_id");--> statement-breakpoint
CREATE INDEX "work_intakes_project_idx" ON "work_intakes" USING btree ("tenant_id","project_id");--> statement-breakpoint
ALTER TABLE "issues" ADD CONSTRAINT "issues_tenant_id_reviewer_id_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","reviewer_id") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issues" ADD CONSTRAINT "issues_tenant_id_acceptor_id_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","acceptor_id") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_tenant_id_project_id_projects_tenant_id_id_fk" FOREIGN KEY ("tenant_id","project_id") REFERENCES "public"."projects"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_tenant_id_requirement_id_requirements_tenant_id_id_fk" FOREIGN KEY ("tenant_id","requirement_id") REFERENCES "public"."requirements"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_tenant_id_parent_id_projects_tenant_id_id_fk" FOREIGN KEY ("tenant_id","parent_id") REFERENCES "public"."projects"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "projects_parent_idx" ON "projects" USING btree ("tenant_id","parent_id");--> statement-breakpoint
ALTER TABLE "notifications" DROP COLUMN "status";--> statement-breakpoint
ALTER TABLE "notifications" DROP COLUMN "external_id";--> statement-breakpoint
ALTER TABLE "notifications" DROP COLUMN "error";--> statement-breakpoint
ALTER TABLE "notifications" DROP COLUMN "updated_at";--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_tenant_id_person_id_event_key_unique" UNIQUE("tenant_id","person_id","event_key");--> statement-breakpoint
ALTER TABLE "issues" ADD CONSTRAINT "issue_kind" CHECK ("issues"."kind" in ('task','bug','technical'));--> statement-breakpoint
ALTER TABLE "issues" ADD CONSTRAINT "issue_plan_range" CHECK ("issues"."planned_start" is null or "issues"."planned_end" is null or "issues"."planned_start" <= "issues"."planned_end");--> statement-breakpoint
ALTER TABLE "issues" ADD CONSTRAINT "issue_status" CHECK ("issues"."status" in ('triage','backlog','planned','active','review','done','cancelled'));--> statement-breakpoint
ALTER TABLE "memberships" ADD CONSTRAINT "membership_descendant_scope" CHECK (not "memberships"."include_descendants" or "memberships"."role" = 'manager');--> statement-breakpoint
ALTER TABLE "memberships" ADD CONSTRAINT "membership_duties" CHECK ("memberships"."duties" <@ array['executor','reviewer','acceptor','backup']::text[]);--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "project_parent_not_self" CHECK ("projects"."parent_id" is null or "projects"."parent_id" <> "projects"."id");