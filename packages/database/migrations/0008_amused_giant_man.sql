ALTER TABLE "runs" ALTER COLUMN "project_id" DROP NOT NULL;--> statement-breakpoint
UPDATE "agent_sessions"
SET "scope" = jsonb_set("scope", '{kind}', '"project"', true)
WHERE COALESCE("scope" ->> 'kind', '') = '';--> statement-breakpoint
UPDATE "agent_run_links"
SET "scope" = jsonb_set("scope", '{kind}', '"project"', true)
WHERE COALESCE("scope" ->> 'kind', '') = '';