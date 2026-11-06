CREATE TABLE "feishu_user_credentials" (
	"tenant_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"access_token_encrypted" text NOT NULL,
	"access_token_expires_at" timestamp with time zone NOT NULL,
	"refresh_token_encrypted" text,
	"refresh_token_expires_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "feishu_user_credentials_tenant_id_person_id_pk" PRIMARY KEY("tenant_id","person_id")
);
--> statement-breakpoint
ALTER TABLE "thread_document_references" DROP CONSTRAINT "thread_document_references_status";--> statement-breakpoint
ALTER TABLE "feishu_user_credentials" ADD CONSTRAINT "feishu_user_credentials_tenant_id_person_id_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","person_id") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "thread_document_references" ADD CONSTRAINT "thread_document_references_status" CHECK ("thread_document_references"."status" in ('linked','unverified','restricted','reconnect_required','unavailable','not_found'));