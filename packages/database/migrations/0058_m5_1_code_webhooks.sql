CREATE TABLE "code_webhook_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"delivery_id" text NOT NULL,
	"event" text NOT NULL,
	"action" text,
	"pull_number" integer,
	"payload" jsonb NOT NULL,
	"status" text DEFAULT 'received' NOT NULL,
	"result" text,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone,
	CONSTRAINT "code_webhook_deliveries_tenant_id_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "code_webhook_deliveries_identity" UNIQUE("connection_id","delivery_id"),
	CONSTRAINT "code_webhook_delivery_status" CHECK ("code_webhook_deliveries"."status" in ('received','processed','ignored','failed'))
);
--> statement-breakpoint
ALTER TABLE "code_connections" ADD COLUMN "webhook_secret_encrypted" text;--> statement-breakpoint
ALTER TABLE "code_connections" ADD COLUMN "auto_advance" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "code_webhook_deliveries" ADD CONSTRAINT "code_webhook_deliveries_connection_fk" FOREIGN KEY ("tenant_id","connection_id") REFERENCES "public"."code_connections"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "code_webhook_deliveries_recent_idx" ON "code_webhook_deliveries" USING btree ("tenant_id","connection_id","received_at");