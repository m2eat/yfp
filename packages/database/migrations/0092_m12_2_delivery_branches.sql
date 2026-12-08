ALTER TABLE "code_connections" ADD COLUMN "delivery_branches" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "code_connections" ADD CONSTRAINT "code_connection_delivery_branches" CHECK (cardinality("code_connections"."delivery_branches") <= 20);--> statement-breakpoint
-- Each connection keeps delivering into the one branch it named.
UPDATE "code_connections" SET "delivery_branches" = ARRAY["target_branch"];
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
  IF ROW(NEW.name, NEW.credential_encrypted, NEW.reader_ids, NEW.delivery_branches, NEW.required_checks, NEW.checks_exemption_reason, NEW.enabled)
    IS DISTINCT FROM ROW(OLD.name, OLD.credential_encrypted, OLD.reader_ids, OLD.delivery_branches, OLD.required_checks, OLD.checks_exemption_reason, OLD.enabled)
    AND NEW.row_version <> OLD.row_version + 1 THEN
    RAISE EXCEPTION 'Code connection configuration update must advance version once' USING ERRCODE = '23514';
  END IF;
  IF ROW(NEW.name, NEW.credential_encrypted, NEW.reader_ids, NEW.delivery_branches, NEW.required_checks, NEW.checks_exemption_reason, NEW.enabled)
    IS NOT DISTINCT FROM ROW(OLD.name, OLD.credential_encrypted, OLD.reader_ids, OLD.delivery_branches, OLD.required_checks, OLD.checks_exemption_reason, OLD.enabled)
    AND NEW.row_version <> OLD.row_version THEN
    RAISE EXCEPTION 'Code connection check state must not advance configuration version' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
