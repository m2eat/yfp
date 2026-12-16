-- Watching because one was mentioned or took part in the discussion, rather than by choice.
ALTER TABLE "issue_watchers" ADD COLUMN "reason" text;--> statement-breakpoint
ALTER TABLE "issue_watchers" ADD CONSTRAINT "issue_watcher_reason" CHECK ("issue_watchers"."reason" is null or ("issue_watchers"."watching" and "issue_watchers"."reason" in ('mentioned','commented')));