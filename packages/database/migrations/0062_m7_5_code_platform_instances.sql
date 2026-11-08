CREATE TABLE "code_platform_instances" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"name" text NOT NULL,
	"instance_url" text NOT NULL,
	"credential_encrypted" text,
	"share_credential" boolean DEFAULT false NOT NULL,
	"webhook_secret_encrypted" text,
	"enabled" boolean DEFAULT true NOT NULL,
	"row_version" integer DEFAULT 1 NOT NULL,
	"checked_at" timestamp with time zone,
	"checked_account" text,
	"check_error" text,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "code_platform_instances_tenant_id_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "code_platform_instances_identity" UNIQUE("tenant_id","provider","instance_url"),
	CONSTRAINT "code_platform_instance_provider" CHECK ("code_platform_instances"."provider" in ('github','gitlab','gitea')),
	CONSTRAINT "code_platform_instance_name" CHECK (length("code_platform_instances"."name") between 1 and 200),
	CONSTRAINT "code_platform_instance_url" CHECK (length("code_platform_instances"."instance_url") between 1 and 2048),
	CONSTRAINT "code_platform_instance_share" CHECK (not "code_platform_instances"."share_credential" or "code_platform_instances"."credential_encrypted" is not null),
	CONSTRAINT "code_platform_instance_version" CHECK ("code_platform_instances"."row_version" > 0)
);
--> statement-breakpoint
ALTER TABLE "code_webhook_deliveries" ALTER COLUMN "connection_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "code_connections" ADD COLUMN "instance_id" uuid;--> statement-breakpoint
ALTER TABLE "code_webhook_deliveries" ADD COLUMN "instance_id" uuid;--> statement-breakpoint
ALTER TABLE "code_platform_instances" ADD CONSTRAINT "code_platform_instances_tenant_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_platform_instances" ADD CONSTRAINT "code_platform_instances_creator_fk" FOREIGN KEY ("tenant_id","created_by") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
INSERT INTO "code_platform_instances" ("tenant_id", "provider", "name", "instance_url", "created_by", "created_at")
SELECT DISTINCT ON ("tenant_id", "provider", "instance_url")
  "tenant_id", "provider", substring("instance_url" from '^https?://([^/]+)'), "instance_url", "created_by", "created_at"
FROM "code_connections"
ORDER BY "tenant_id", "provider", "instance_url", "created_at", "id";--> statement-breakpoint
UPDATE "code_connections" AS "connection" SET "instance_id" = "instance"."id"
FROM "code_platform_instances" AS "instance"
WHERE "instance"."tenant_id" = "connection"."tenant_id" AND "instance"."provider" = "connection"."provider" AND "instance"."instance_url" = "connection"."instance_url";--> statement-breakpoint
ALTER TABLE "code_connections" ALTER COLUMN "instance_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "code_connections" ADD CONSTRAINT "code_connections_instance_fk" FOREIGN KEY ("tenant_id","instance_id") REFERENCES "public"."code_platform_instances"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_webhook_deliveries" ADD CONSTRAINT "code_webhook_deliveries_instance_fk" FOREIGN KEY ("tenant_id","instance_id") REFERENCES "public"."code_platform_instances"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "code_connections_instance_idx" ON "code_connections" USING btree ("tenant_id","instance_id");--> statement-breakpoint
CREATE UNIQUE INDEX "code_webhook_deliveries_unrouted_identity" ON "code_webhook_deliveries" USING btree ("instance_id","delivery_id") WHERE "code_webhook_deliveries"."connection_id" is null;--> statement-breakpoint
CREATE INDEX "code_webhook_deliveries_instance_recent_idx" ON "code_webhook_deliveries" USING btree ("tenant_id","instance_id","received_at");--> statement-breakpoint
ALTER TABLE "code_webhook_deliveries" ADD CONSTRAINT "code_webhook_delivery_target" CHECK ("code_webhook_deliveries"."connection_id" is not null or "code_webhook_deliveries"."instance_id" is not null);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION guard_code_connection_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
    OR NEW.project_id IS DISTINCT FROM OLD.project_id
    OR NEW.instance_id IS DISTINCT FROM OLD.instance_id
    OR NEW.provider IS DISTINCT FROM OLD.provider
    OR NEW.instance_url IS DISTINCT FROM OLD.instance_url
    OR NEW.repository IS DISTINCT FROM OLD.repository
    OR NEW.created_by IS DISTINCT FROM OLD.created_by
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Code connection identity is immutable' USING ERRCODE = '23514';
  END IF;
  IF NEW.row_version < OLD.row_version THEN
    RAISE EXCEPTION 'Code connection version cannot decrease' USING ERRCODE = '23514';
  END IF;
  IF ROW(NEW.name, NEW.credential_encrypted, NEW.reader_ids, NEW.target_branch, NEW.required_checks, NEW.checks_exemption_reason, NEW.enabled)
    IS DISTINCT FROM ROW(OLD.name, OLD.credential_encrypted, OLD.reader_ids, OLD.target_branch, OLD.required_checks, OLD.checks_exemption_reason, OLD.enabled)
    AND NEW.row_version <> OLD.row_version + 1 THEN
    RAISE EXCEPTION 'Code connection configuration update must advance version once' USING ERRCODE = '23514';
  END IF;
  IF ROW(NEW.name, NEW.credential_encrypted, NEW.reader_ids, NEW.target_branch, NEW.required_checks, NEW.checks_exemption_reason, NEW.enabled)
    IS NOT DISTINCT FROM ROW(OLD.name, OLD.credential_encrypted, OLD.reader_ids, OLD.target_branch, OLD.required_checks, OLD.checks_exemption_reason, OLD.enabled)
    AND NEW.row_version <> OLD.row_version THEN
    RAISE EXCEPTION 'Code connection check state must not advance configuration version' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;