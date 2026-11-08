CREATE TABLE "code_commit_refs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"repository_id" uuid NOT NULL,
	"issue_id" uuid NOT NULL,
	"sha" text NOT NULL,
	"branch" text NOT NULL,
	"summary" text NOT NULL,
	"url" text,
	"author_login" text,
	"author_name" text,
	"author_person_id" uuid,
	"committed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "code_commit_refs_identity" UNIQUE("tenant_id","repository_id","sha","issue_id")
);
--> statement-breakpoint
ALTER TABLE "code_commit_refs" ADD CONSTRAINT "code_commit_refs_repository_fk" FOREIGN KEY ("tenant_id","repository_id") REFERENCES "public"."code_repositories"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_commit_refs" ADD CONSTRAINT "code_commit_refs_issue_fk" FOREIGN KEY ("tenant_id","issue_id") REFERENCES "public"."issues"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_commit_refs" ADD CONSTRAINT "code_commit_refs_author_fk" FOREIGN KEY ("tenant_id","author_person_id") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "code_commit_refs_issue_idx" ON "code_commit_refs" USING btree ("tenant_id","issue_id","committed_at");