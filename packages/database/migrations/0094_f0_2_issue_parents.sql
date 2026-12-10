ALTER TABLE "issues" ADD COLUMN "parent_id" uuid;--> statement-breakpoint
ALTER TABLE "issues" ADD CONSTRAINT "issues_tenant_project_id_unique" UNIQUE("tenant_id","project_id","id");--> statement-breakpoint
ALTER TABLE "issues" ADD CONSTRAINT "issues_parent_fk" FOREIGN KEY ("tenant_id","project_id","parent_id") REFERENCES "public"."issues"("tenant_id","project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "issues_parent_idx" ON "issues" USING btree ("tenant_id","parent_id") WHERE "issues"."parent_id" is not null;--> statement-breakpoint
ALTER TABLE "issues" ADD CONSTRAINT "issue_parent_not_self" CHECK ("issues"."parent_id" is null or "issues"."parent_id" <> "issues"."id");--> statement-breakpoint
-- A work item tree is at most three levels deep and has no cycles. Changes within one project take a transaction
-- lock first, so two concurrent moves cannot together form a cycle or a fourth level; each query below then sees
-- what the previous holder committed.
CREATE OR REPLACE FUNCTION guard_issue_parent() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  above integer;
  below integer;
  cyclic boolean;
BEGIN
  IF NEW.parent_id IS NULL THEN
    RETURN NEW;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('issue_tree:' || NEW.tenant_id::text || ':' || NEW.project_id::text, 0));
  WITH RECURSIVE ancestors(id, parent_id, level) AS (
    SELECT i.id, i.parent_id, 1 FROM issues i WHERE i.tenant_id = NEW.tenant_id AND i.id = NEW.parent_id
    UNION ALL
    SELECT i.id, i.parent_id, a.level + 1 FROM issues i JOIN ancestors a ON i.tenant_id = NEW.tenant_id AND i.id = a.parent_id
    WHERE a.id <> NEW.id AND a.level < 4
  )
  SELECT coalesce(max(level), 1), coalesce(bool_or(id = NEW.id), false) INTO above, cyclic FROM ancestors;
  IF cyclic THEN
    RAISE EXCEPTION 'An issue cannot be placed under itself or one of its children' USING ERRCODE = '23514', CONSTRAINT = 'issue_parent_cycle';
  END IF;
  WITH RECURSIVE descendants(id, level) AS (
    SELECT i.id, 1 FROM issues i WHERE i.tenant_id = NEW.tenant_id AND i.parent_id = NEW.id
    UNION ALL
    SELECT i.id, d.level + 1 FROM issues i JOIN descendants d ON i.tenant_id = NEW.tenant_id AND i.parent_id = d.id
    WHERE d.level < 3
  )
  SELECT coalesce(max(level), 0) INTO below FROM descendants;
  IF above + 1 + below > 3 THEN
    RAISE EXCEPTION 'Work item trees are at most three levels deep' USING ERRCODE = '23514', CONSTRAINT = 'issue_parent_depth';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "issues_guard_parent" BEFORE INSERT OR UPDATE OF "parent_id" ON "issues"
  FOR EACH ROW WHEN (NEW.parent_id IS NOT NULL) EXECUTE FUNCTION guard_issue_parent();
