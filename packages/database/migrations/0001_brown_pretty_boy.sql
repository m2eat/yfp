ALTER TABLE "issues" ADD COLUMN "proposed_due_at" timestamp with time zone;
--> statement-breakpoint
UPDATE issues SET proposed_due_at = (proposals.content->>'dueAt')::timestamptz
FROM proposals
WHERE issues.tenant_id = proposals.tenant_id
  AND issues.id::text = proposals.content->>'issueId'
  AND proposals.status = 'applied';