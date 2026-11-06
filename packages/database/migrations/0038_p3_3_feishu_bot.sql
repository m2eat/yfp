CREATE TABLE "feishu_bot_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"app_id" text NOT NULL,
	"message_id" text NOT NULL,
	"sender_open_id" text NOT NULL,
	"text" text NOT NULL,
	"status" text DEFAULT 'received' NOT NULL,
	"session_id" uuid,
	"run_id" uuid,
	"reply_text" text,
	"reply_job_id" uuid,
	"reply_operation_id" uuid,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "feishu_bot_message_provider_unique" UNIQUE("app_id","message_id"),
	CONSTRAINT "feishu_bot_message_status" CHECK ("feishu_bot_messages"."status" in ('received','running','replying','replied','failed'))
);
--> statement-breakpoint
ALTER TABLE "external_operations" DROP CONSTRAINT "external_operation_action";--> statement-breakpoint
ALTER TABLE "feishu_bot_messages" ADD CONSTRAINT "feishu_bot_messages_tenant_id_person_id_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","person_id") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "feishu_bot_messages_person_idx" ON "feishu_bot_messages" USING btree ("tenant_id","person_id","created_at");--> statement-breakpoint
CREATE INDEX "feishu_bot_messages_run_idx" ON "feishu_bot_messages" USING btree ("tenant_id","run_id");--> statement-breakpoint
ALTER TABLE "external_operations" ADD CONSTRAINT "external_operation_action" CHECK ("external_operations"."action" in ('feishu.message.create','feishu.image.create','feishu.file.create') and "external_operations"."source_kind" in ('notification_delivery','feishu_self_message','feishu_bot_reply') and ("external_operations"."source_kind" not in ('feishu_self_message','feishu_bot_reply') or ("external_operations"."action" = 'feishu.message.create' and "external_operations"."owner" = 'feishu')) and ("external_operations"."source_kind" <> 'notification_delivery' or "external_operations"."owner" = 'notifications'));