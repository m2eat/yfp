CREATE TABLE "code_pull_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"repository_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"url" text,
	"title" text,
	"author_login" text,
	"author_person_id" uuid,
	"head_branch" text,
	"base_branch" text,
	"head_sha" text,
	"draft" boolean DEFAULT false NOT NULL,
	"state" text,
	"opened_at" timestamp with time zone,
	"merged_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"merge_commit_sha" text,
	"synced_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "code_pull_requests_tenant_id_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "code_pull_requests_identity" UNIQUE("tenant_id","repository_id","number"),
	CONSTRAINT "code_pull_request_number" CHECK ("code_pull_requests"."number" > 0),
	CONSTRAINT "code_pull_request_state" CHECK ("code_pull_requests"."state" is null or "code_pull_requests"."state" in ('open','closed','merged'))
);
--> statement-breakpoint
CREATE TABLE "code_repositories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"instance_id" uuid NOT NULL,
	"external_id" text,
	"name" text NOT NULL,
	"url" text,
	"default_branch" text,
	"synced_at" timestamp with time zone,
	"sync_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "code_repositories_tenant_id_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "code_repository_name" CHECK (length("code_repositories"."name") between 1 and 500)
);
--> statement-breakpoint
DROP INDEX "code_repository_assignments_identity";--> statement-breakpoint
ALTER TABLE "code_connections" ADD COLUMN "repository_id" uuid;--> statement-breakpoint
ALTER TABLE "code_pull_links" ADD COLUMN "pull_request_id" uuid;--> statement-breakpoint
ALTER TABLE "code_repository_assignments" ADD COLUMN "repository_id" uuid;--> statement-breakpoint
-- A removed link stays immutable except for the PR row it points at, which a repository merge may repoint.
CREATE OR REPLACE FUNCTION guard_code_pull_link() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
    OR NEW.issue_id IS DISTINCT FROM OLD.issue_id
    OR NEW.connection_id IS DISTINCT FROM OLD.connection_id
    OR NEW.number IS DISTINCT FROM OLD.number
    OR NEW.linked_at IS DISTINCT FROM OLD.linked_at
    OR NEW.linked_by IS DISTINCT FROM OLD.linked_by THEN
    RAISE EXCEPTION 'Code pull link identity is immutable' USING ERRCODE = '23514';
  END IF;
  IF NOT OLD.active AND (to_jsonb(NEW) - 'pull_request_id') IS DISTINCT FROM (to_jsonb(OLD) - 'pull_request_id') THEN
    RAISE EXCEPTION 'Removed code pull links are immutable' USING ERRCODE = '23514';
  END IF;
  IF OLD.active AND NOT NEW.active AND (
    NEW.removed_at IS NULL OR NEW.removed_by IS NULL OR NEW.removal_reason IS NULL
  ) THEN
    RAISE EXCEPTION 'Removed code pull links require immutable removal evidence' USING ERRCODE = '23514';
  END IF;
  IF NEW.refresh_generation < OLD.refresh_generation OR NEW.observation_generation < OLD.observation_generation THEN
    RAISE EXCEPTION 'Code pull refresh generation cannot decrease' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
-- One repository row per name connected or assigned on an instance, named as first connected or assigned.
INSERT INTO "code_repositories" ("tenant_id", "instance_id", "name", "created_at")
SELECT DISTINCT ON ("tenant_id", "instance_id", lower("name")) "tenant_id", "instance_id", "name", "created_at"
FROM (
  SELECT "tenant_id", "instance_id", "repository" AS "name", "created_at" FROM "code_connections"
  UNION ALL
  SELECT "tenant_id", "instance_id", "repository", "created_at" FROM "code_repository_assignments"
) AS "named"
ORDER BY "tenant_id", "instance_id", lower("name"), "created_at";
--> statement-breakpoint
-- The platform id comes from connection checks and stored evidence; an ambiguous one is left for the sync job.
WITH "known" AS (
  SELECT "repository"."id", "repository"."tenant_id", "repository"."instance_id",
    max("ids"."external_id") AS "external_id", count(DISTINCT "ids"."external_id") AS "candidates"
  FROM "code_repositories" AS "repository"
  JOIN (
    SELECT "tenant_id", "instance_id", "repository" AS "name", "repository_info"->>'id' AS "external_id" FROM "code_connections"
    UNION ALL
    SELECT "connection"."tenant_id", "connection"."instance_id", "connection"."repository", "observation"."snapshot"->'repository'->>'id'
    FROM "code_observations" AS "observation"
    JOIN "code_pull_links" AS "link" ON "link"."tenant_id" = "observation"."tenant_id" AND "link"."id" = "observation"."link_id"
    JOIN "code_connections" AS "connection" ON "connection"."tenant_id" = "link"."tenant_id" AND "connection"."id" = "link"."connection_id"
  ) AS "ids" ON "ids"."tenant_id" = "repository"."tenant_id" AND "ids"."instance_id" = "repository"."instance_id" AND lower("ids"."name") = lower("repository"."name")
  WHERE coalesce("ids"."external_id", '') <> ''
  GROUP BY "repository"."id", "repository"."tenant_id", "repository"."instance_id"
)
UPDATE "code_repositories" AS "repository" SET "external_id" = "known"."external_id"
FROM "known"
WHERE "repository"."id" = "known"."id" AND "known"."candidates" = 1
  AND NOT EXISTS (
    SELECT 1 FROM "known" AS "other"
    WHERE "other"."tenant_id" = "known"."tenant_id" AND "other"."instance_id" = "known"."instance_id"
      AND "other"."external_id" = "known"."external_id" AND "other"."id" <> "known"."id"
  );
--> statement-breakpoint
UPDATE "code_connections" AS "connection" SET "repository_id" = "repository"."id"
FROM "code_repositories" AS "repository"
WHERE "repository"."tenant_id" = "connection"."tenant_id" AND "repository"."instance_id" = "connection"."instance_id"
  AND lower("repository"."name") = lower("connection"."repository");
--> statement-breakpoint
UPDATE "code_repository_assignments" AS "assignment" SET "repository_id" = "repository"."id"
FROM "code_repositories" AS "repository"
WHERE "repository"."tenant_id" = "assignment"."tenant_id" AND "repository"."instance_id" = "assignment"."instance_id"
  AND lower("repository"."name") = lower("assignment"."repository");
--> statement-breakpoint
-- One PR row per repository and number linked so far, filled from the latest evidence any of its links observed.
INSERT INTO "code_pull_requests" (
  "tenant_id", "repository_id", "number", "url", "title", "head_branch", "base_branch", "head_sha", "state", "merged_at", "merge_commit_sha", "synced_at"
)
SELECT DISTINCT ON ("link"."tenant_id", "connection"."repository_id", "link"."number")
  "link"."tenant_id", "connection"."repository_id", "link"."number",
  "observation"."snapshot"->>'url', "observation"."snapshot"->>'title', "observation"."snapshot"->>'headBranch',
  "observation"."snapshot"->>'targetBranch', "observation"."snapshot"->>'headSha', "observation"."snapshot"->>'state',
  ("observation"."snapshot"->>'mergedAt')::timestamptz, "observation"."snapshot"->>'mergeCommitSha', "observation"."observed_at"
FROM "code_pull_links" AS "link"
JOIN "code_connections" AS "connection" ON "connection"."tenant_id" = "link"."tenant_id" AND "connection"."id" = "link"."connection_id"
LEFT JOIN "code_observations" AS "observation" ON "observation"."tenant_id" = "link"."tenant_id" AND "observation"."link_id" = "link"."id"
ORDER BY "link"."tenant_id", "connection"."repository_id", "link"."number", "observation"."observed_at" DESC NULLS LAST;
--> statement-breakpoint
UPDATE "code_pull_links" AS "link" SET "pull_request_id" = "pull"."id"
FROM "code_connections" AS "connection", "code_pull_requests" AS "pull"
WHERE "connection"."tenant_id" = "link"."tenant_id" AND "connection"."id" = "link"."connection_id"
  AND "pull"."tenant_id" = "link"."tenant_id" AND "pull"."repository_id" = "connection"."repository_id" AND "pull"."number" = "link"."number";
--> statement-breakpoint
ALTER TABLE "code_connections" ALTER COLUMN "repository_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "code_pull_links" ALTER COLUMN "pull_request_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "code_repository_assignments" ALTER COLUMN "repository_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "code_pull_requests" ADD CONSTRAINT "code_pull_requests_repository_fk" FOREIGN KEY ("tenant_id","repository_id") REFERENCES "public"."code_repositories"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_pull_requests" ADD CONSTRAINT "code_pull_requests_author_fk" FOREIGN KEY ("tenant_id","author_person_id") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_repositories" ADD CONSTRAINT "code_repositories_instance_fk" FOREIGN KEY ("tenant_id","instance_id") REFERENCES "public"."code_platform_instances"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "code_pull_requests_state_idx" ON "code_pull_requests" USING btree ("tenant_id","repository_id","state");--> statement-breakpoint
CREATE UNIQUE INDEX "code_repositories_external_identity" ON "code_repositories" USING btree ("tenant_id","instance_id","external_id") WHERE "code_repositories"."external_id" is not null;--> statement-breakpoint
CREATE INDEX "code_repositories_name_idx" ON "code_repositories" USING btree ("tenant_id","instance_id",lower("name"));--> statement-breakpoint
ALTER TABLE "code_connections" ADD CONSTRAINT "code_connections_repository_fk" FOREIGN KEY ("tenant_id","repository_id") REFERENCES "public"."code_repositories"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_pull_links" ADD CONSTRAINT "code_pull_links_pull_request_fk" FOREIGN KEY ("tenant_id","pull_request_id") REFERENCES "public"."code_pull_requests"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_repository_assignments" ADD CONSTRAINT "code_repository_assignments_repository_fk" FOREIGN KEY ("tenant_id","repository_id") REFERENCES "public"."code_repositories"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "code_connections_repository_idx" ON "code_connections" USING btree ("tenant_id","repository_id");--> statement-breakpoint
CREATE INDEX "code_pull_links_pull_request_idx" ON "code_pull_links" USING btree ("tenant_id","pull_request_id");--> statement-breakpoint
CREATE UNIQUE INDEX "code_repository_assignments_identity" ON "code_repository_assignments" USING btree ("tenant_id","repository_id","project_id");