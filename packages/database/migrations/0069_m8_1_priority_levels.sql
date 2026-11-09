ALTER TABLE "issues" DROP CONSTRAINT "issue_priority";--> statement-breakpoint
UPDATE "issues" SET "priority" = 'medium' WHERE "priority" = 'normal';--> statement-breakpoint
ALTER TABLE "issues" ALTER COLUMN "priority" SET DEFAULT 'medium';--> statement-breakpoint
ALTER TABLE "issues" ADD CONSTRAINT "issue_priority" CHECK ("issues"."priority" in ('urgent','high','medium','low','none'));--> statement-breakpoint
-- Stored copies that are read back as input: automation conditions, undo of field edits, and batch edits awaiting confirmation.
-- Plan baselines and plan changes are evidence and keep `normal`; readers treat it as `medium`.
UPDATE "automations" SET "conditions" = jsonb_set("conditions", '{priorities}', (
  SELECT coalesce(jsonb_agg(CASE WHEN value = '"normal"'::jsonb THEN '"medium"'::jsonb ELSE value END), '[]'::jsonb)
  FROM jsonb_array_elements("conditions"->'priorities') AS value
)) WHERE "conditions"->'priorities' @> '["normal"]'::jsonb;--> statement-breakpoint
UPDATE "command_activities" SET "undo" = jsonb_set("undo", '{previous,priority}', '"medium"'::jsonb)
WHERE "undo"->'previous'->>'priority' = 'normal';--> statement-breakpoint
UPDATE "command_activities" SET "input" = jsonb_set("input", '{items}', (
  SELECT jsonb_agg(CASE WHEN item->'changes'->>'priority' = 'normal' THEN jsonb_set(item, '{changes,priority}', '"medium"'::jsonb) ELSE item END ORDER BY position)
  FROM jsonb_array_elements("input"->'items') WITH ORDINALITY AS entry(item, position)
)) WHERE jsonb_typeof("input"->'items') = 'array'
  AND EXISTS (SELECT 1 FROM jsonb_array_elements("input"->'items') AS item WHERE item->'changes'->>'priority' = 'normal');
