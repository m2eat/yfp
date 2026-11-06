-- M11 maintenance cutover: stop old API/Worker writers before applying.
-- Old proposals keep their IDs, content and hashes; no epoch is invented for them.
ALTER TABLE "proposals" ADD COLUMN "work_epoch" integer;--> statement-breakpoint
ALTER TABLE "proposals" ADD CONSTRAINT "proposal_work_epoch" CHECK ("proposals"."work_epoch" is null or "proposals"."work_epoch" > 0);
--> statement-breakpoint
UPDATE proposals SET status = 'rejected' WHERE status = 'pending';
--> statement-breakpoint
CREATE FUNCTION guard_proposal_work_epoch() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.work_epoch IS NULL OR NEW.work_epoch <= 0 THEN
      RAISE EXCEPTION 'New Work proposals require an admitted epoch' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.work_epoch IS DISTINCT FROM OLD.work_epoch THEN
    RAISE EXCEPTION 'Proposal Work epoch is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER proposal_work_epoch_guard BEFORE INSERT OR UPDATE ON proposals
FOR EACH ROW EXECUTE FUNCTION guard_proposal_work_epoch();