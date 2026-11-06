ALTER TABLE "external_operations" ADD COLUMN "projected_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "external_operations" ADD COLUMN "projection_error" text;--> statement-breakpoint
ALTER TABLE "external_operations" ADD CONSTRAINT "external_operation_projection" CHECK (("external_operations"."projected_at" is null or ("external_operations"."response_hash" is not null and "external_operations"."projection_error" is null)) and ("external_operations"."projection_error" is null or ("external_operations"."response_hash" is not null and "external_operations"."projected_at" is null and length("external_operations"."projection_error") > 0)));
--> statement-breakpoint
CREATE FUNCTION guard_external_operation_projection() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.projected_at IS NOT NULL OR NEW.projection_error IS NOT NULL THEN
      RAISE EXCEPTION 'External owner projection requires a previously recorded outcome' USING ERRCODE = '23514';
    END IF;
  ELSE
    IF OLD.projected_at IS NOT NULL
      AND ROW(NEW.projected_at, NEW.projection_error) IS DISTINCT FROM ROW(OLD.projected_at, OLD.projection_error) THEN
      RAISE EXCEPTION 'Completed external owner projections are immutable' USING ERRCODE = '23514';
    END IF;
    IF OLD.projection_error IS NOT NULL AND NEW.projection_error IS NULL AND NEW.projected_at IS NULL THEN
      RAISE EXCEPTION 'Projection failure remains visible until owner settlement completes' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER external_operation_projection_guard BEFORE INSERT OR UPDATE ON external_operations
FOR EACH ROW EXECUTE FUNCTION guard_external_operation_projection();