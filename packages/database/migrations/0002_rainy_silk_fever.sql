DELETE FROM "oauth_states";--> statement-breakpoint
ALTER TABLE "oauth_states" DROP COLUMN "code_verifier";