ALTER TABLE "issue_status_changes" ADD COLUMN "sent_back" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- Before send-backs, the only way back was a return from review to active work.
UPDATE "issue_status_changes" SET "sent_back" = true WHERE "from_stage" = 'review' AND "to_stage" = 'active';
