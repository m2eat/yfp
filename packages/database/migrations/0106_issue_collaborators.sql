ALTER TABLE "issues" ADD COLUMN "collaborator_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL;--> statement-breakpoint
CREATE INDEX "issues_collaborators_idx" ON "issues" USING gin ("collaborator_ids");--> statement-breakpoint
ALTER TABLE "issues" ADD CONSTRAINT "issue_collaborators" CHECK (cardinality("issues"."collaborator_ids") <= 10);