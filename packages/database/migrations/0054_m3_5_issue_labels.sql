ALTER TABLE "issues" ADD COLUMN "labels" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
CREATE INDEX "issues_labels_idx" ON "issues" USING gin ("labels");--> statement-breakpoint
ALTER TABLE "issues" ADD CONSTRAINT "issue_labels" CHECK (cardinality("issues"."labels") <= 10);