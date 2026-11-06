-- M11: a confirmation must retain the module epochs that admitted its preview.
-- Legacy previews keep their confirmation hashes and source evidence, but cannot authorize a new send.
ALTER TABLE "notification_previews" ADD COLUMN "module_epochs" jsonb;--> statement-breakpoint
ALTER TABLE "notification_previews" ADD CONSTRAINT "notification_preview_epochs" CHECK ("notification_previews"."module_epochs" is null or jsonb_typeof("notification_previews"."module_epochs") = 'object');
--> statement-breakpoint
UPDATE notification_previews SET status = 'cancelled' WHERE status = 'ready';
--> statement-breakpoint
CREATE FUNCTION guard_notification_preview_epochs() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  epoch jsonb;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.module_epochs IS NULL OR jsonb_typeof(NEW.module_epochs) <> 'object' OR NEW.module_epochs = '{}'::jsonb THEN
      RAISE EXCEPTION 'New notification previews require admitted module epochs' USING ERRCODE = '23514';
    END IF;
    FOR epoch IN SELECT value FROM jsonb_each(NEW.module_epochs) LOOP
      IF jsonb_typeof(epoch) <> 'number' OR epoch::text !~ '^[1-9][0-9]*$' THEN
        RAISE EXCEPTION 'Notification preview module epochs must be positive integers' USING ERRCODE = '23514';
      END IF;
    END LOOP;
  ELSIF NEW.module_epochs IS DISTINCT FROM OLD.module_epochs THEN
    RAISE EXCEPTION 'Notification preview module epochs are immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER notification_preview_epochs_guard BEFORE INSERT OR UPDATE ON notification_previews
FOR EACH ROW EXECUTE FUNCTION guard_notification_preview_epochs();