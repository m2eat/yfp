ALTER TABLE "issues" ADD COLUMN "rank" double precision;--> statement-breakpoint
-- Existing work keeps the order it was shown in: newest first.
UPDATE "issues" SET "rank" = "ordered"."position" * 1024 FROM (
  SELECT "id", row_number() OVER (PARTITION BY "tenant_id", "project_id" ORDER BY "created_at" DESC, "id" DESC) AS "position" FROM "issues"
) AS "ordered" WHERE "ordered"."id" = "issues"."id";--> statement-breakpoint
ALTER TABLE "issues" ALTER COLUMN "rank" SET NOT NULL;--> statement-breakpoint
CREATE INDEX "issues_rank_idx" ON "issues" USING btree ("tenant_id","project_id","rank");--> statement-breakpoint
-- New work, from any insert path, goes above everything else in its project.
CREATE FUNCTION "assign_issue_rank"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."rank" IS NULL THEN
    SELECT coalesce(min("rank"), 0) - 1024 INTO NEW."rank" FROM "issues"
    WHERE "tenant_id" = NEW."tenant_id" AND "project_id" = NEW."project_id";
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "issues_assign_rank" BEFORE INSERT ON "issues" FOR EACH ROW EXECUTE FUNCTION "assign_issue_rank"();
