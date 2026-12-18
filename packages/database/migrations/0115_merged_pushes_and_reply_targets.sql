-- Feishu deliveries that later notices about the same work item fold into, and replies that answer a reply.
ALTER TABLE "thread_comments" ADD COLUMN "reply_to_id" uuid;--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD COLUMN "merge_key" text;--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD COLUMN "merged_count" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD COLUMN "merged_messages" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "thread_comments" ADD CONSTRAINT "thread_comments_tenant_id_reply_to_id_thread_comments_tenant_id_id_fk" FOREIGN KEY ("tenant_id","reply_to_id") REFERENCES "public"."thread_comments"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "notification_deliveries_merge_idx" ON "notification_deliveries" USING btree ("tenant_id","target_person_id","merge_key") WHERE "notification_deliveries"."merge_key" is not null;--> statement-breakpoint
ALTER TABLE "thread_comments" ADD CONSTRAINT "thread_comment_reply_to" CHECK ("thread_comments"."reply_to_id" is null or "thread_comments"."parent_id" is not null);--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_delivery_merged" CHECK ("notification_deliveries"."merged_count" >= 1 and cardinality("notification_deliveries"."merged_messages") <= 5);