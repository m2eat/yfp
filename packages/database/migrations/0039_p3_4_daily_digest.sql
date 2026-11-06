CREATE TABLE "feishu_daily_digests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"date" text NOT NULL,
	"text" text NOT NULL,
	"status" text NOT NULL,
	"operation_id" uuid,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "feishu_daily_digest_person_date_unique" UNIQUE("tenant_id","person_id","date"),
	CONSTRAINT "feishu_daily_digest_status" CHECK ("feishu_daily_digests"."status" in ('sending','sent','failed','skipped')),
	CONSTRAINT "feishu_daily_digest_date" CHECK ("feishu_daily_digests"."date" ~ '^\d{4}-\d{2}-\d{2}$')
);
--> statement-breakpoint
ALTER TABLE "external_operations" DROP CONSTRAINT "external_operation_action";--> statement-breakpoint
ALTER TABLE "feishu_daily_digests" ADD CONSTRAINT "feishu_daily_digests_tenant_id_person_id_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","person_id") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "external_operations" ADD CONSTRAINT "external_operation_action" CHECK ("external_operations"."action" in ('feishu.message.create','feishu.image.create','feishu.file.create') and "external_operations"."source_kind" in ('notification_delivery','feishu_self_message','feishu_bot_reply','feishu_daily_digest') and ("external_operations"."source_kind" not in ('feishu_self_message','feishu_bot_reply','feishu_daily_digest') or ("external_operations"."action" = 'feishu.message.create' and "external_operations"."owner" = 'feishu')) and ("external_operations"."source_kind" <> 'notification_delivery' or "external_operations"."owner" = 'notifications'));