CREATE TABLE "code_connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"name" text NOT NULL,
	"instance_url" text NOT NULL,
	"repository" text NOT NULL,
	"credential_encrypted" text NOT NULL,
	"reader_ids" uuid[] NOT NULL,
	"target_branch" text NOT NULL,
	"required_checks" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"checks_exemption_reason" text DEFAULT '' NOT NULL,
	"repository_info" jsonb,
	"enabled" boolean DEFAULT true NOT NULL,
	"row_version" integer DEFAULT 1 NOT NULL,
	"checked_at" timestamp with time zone,
	"check_error" text,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "code_connections_tenant_id_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "code_connection_provider" CHECK ("code_connections"."provider" in ('github','gitlab','gitea')),
	CONSTRAINT "code_connection_name" CHECK (length("code_connections"."name") between 1 and 200),
	CONSTRAINT "code_connection_instance_url" CHECK (length("code_connections"."instance_url") between 1 and 2048),
	CONSTRAINT "code_connection_repository" CHECK (length("code_connections"."repository") between 1 and 500),
	CONSTRAINT "code_connection_readers" CHECK (cardinality("code_connections"."reader_ids") between 1 and 500),
	CONSTRAINT "code_connection_target_branch" CHECK (length("code_connections"."target_branch") between 1 and 500),
	CONSTRAINT "code_connection_required_checks" CHECK (jsonb_typeof("code_connections"."required_checks") = 'array'),
	CONSTRAINT "code_connection_checks_policy" CHECK ((jsonb_array_length("code_connections"."required_checks") > 0 and length("code_connections"."checks_exemption_reason") = 0)
    or (jsonb_array_length("code_connections"."required_checks") = 0 and length("code_connections"."checks_exemption_reason") between 1 and 2000)),
	CONSTRAINT "code_connection_repository_info" CHECK ("code_connections"."repository_info" is null or jsonb_typeof("code_connections"."repository_info") = 'object'),
	CONSTRAINT "code_connection_version" CHECK ("code_connections"."row_version" > 0)
);
--> statement-breakpoint
CREATE TABLE "code_observations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"link_id" uuid NOT NULL,
	"generation" integer NOT NULL,
	"connection_version" integer NOT NULL,
	"snapshot" jsonb NOT NULL,
	"content_hash" text NOT NULL,
	"observed_at" timestamp with time zone NOT NULL,
	"observed_by" uuid NOT NULL,
	CONSTRAINT "code_observations_tenant_id_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "code_observations_tenant_id_link_id_generation_unique" UNIQUE("tenant_id","link_id","generation"),
	CONSTRAINT "code_observation_generation" CHECK ("code_observations"."generation" > 0),
	CONSTRAINT "code_observation_connection_version" CHECK ("code_observations"."connection_version" > 0),
	CONSTRAINT "code_observation_hash" CHECK ("code_observations"."content_hash" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "code_observation_snapshot" CHECK (jsonb_typeof("code_observations"."snapshot") = 'object')
);
--> statement-breakpoint
CREATE TABLE "code_pull_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"issue_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"linked_at" timestamp with time zone DEFAULT now() NOT NULL,
	"linked_by" uuid NOT NULL,
	"removed_at" timestamp with time zone,
	"removed_by" uuid,
	"removal_reason" text,
	"refresh_generation" integer DEFAULT 0 NOT NULL,
	"observation_generation" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"last_observed_at" timestamp with time zone,
	CONSTRAINT "code_pull_links_tenant_id_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "code_pull_link_number" CHECK ("code_pull_links"."number" > 0),
	CONSTRAINT "code_pull_link_generation" CHECK ("code_pull_links"."refresh_generation" >= "code_pull_links"."observation_generation" and "code_pull_links"."observation_generation" >= 0),
	CONSTRAINT "code_pull_link_removal" CHECK (("code_pull_links"."active" and "code_pull_links"."removed_at" is null and "code_pull_links"."removed_by" is null and "code_pull_links"."removal_reason" is null)
    or (not "code_pull_links"."active" and "code_pull_links"."removed_at" is not null and "code_pull_links"."removed_by" is not null and length("code_pull_links"."removal_reason") between 1 and 2000))
);
--> statement-breakpoint
CREATE TABLE "code_review_decisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"sequence" bigserial NOT NULL,
	"tenant_id" uuid NOT NULL,
	"issue_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"actor_id" uuid NOT NULL,
	"issue_version" integer NOT NULL,
	"content_hash" text NOT NULL,
	"evidence" jsonb NOT NULL,
	"reason" text NOT NULL,
	"acknowledged_limitations" boolean NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "code_review_decisions_tenant_id_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "code_review_decision_kind" CHECK ("code_review_decisions"."kind" in ('approved','changes_requested','accepted')),
	CONSTRAINT "code_review_decision_issue_version" CHECK ("code_review_decisions"."issue_version" > 0),
	CONSTRAINT "code_review_decision_hash" CHECK ("code_review_decisions"."content_hash" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "code_review_decision_reason" CHECK (length("code_review_decisions"."reason") between 1 and 6000),
	CONSTRAINT "code_review_decision_evidence" CHECK (jsonb_typeof("code_review_decisions"."evidence") = 'array' and jsonb_array_length("code_review_decisions"."evidence") between 1 and 100)
);
--> statement-breakpoint
ALTER TABLE "code_connections" ADD CONSTRAINT "code_connections_tenant_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_connections" ADD CONSTRAINT "code_connections_project_fk" FOREIGN KEY ("tenant_id","project_id") REFERENCES "public"."projects"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_connections" ADD CONSTRAINT "code_connections_creator_fk" FOREIGN KEY ("tenant_id","created_by") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_observations" ADD CONSTRAINT "code_observations_tenant_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_observations" ADD CONSTRAINT "code_observations_link_fk" FOREIGN KEY ("tenant_id","link_id") REFERENCES "public"."code_pull_links"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_observations" ADD CONSTRAINT "code_observations_observed_by_fk" FOREIGN KEY ("tenant_id","observed_by") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_pull_links" ADD CONSTRAINT "code_pull_links_tenant_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_pull_links" ADD CONSTRAINT "code_pull_links_issue_fk" FOREIGN KEY ("tenant_id","issue_id") REFERENCES "public"."issues"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_pull_links" ADD CONSTRAINT "code_pull_links_connection_fk" FOREIGN KEY ("tenant_id","connection_id") REFERENCES "public"."code_connections"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_pull_links" ADD CONSTRAINT "code_pull_links_linked_by_fk" FOREIGN KEY ("tenant_id","linked_by") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_pull_links" ADD CONSTRAINT "code_pull_links_removed_by_fk" FOREIGN KEY ("tenant_id","removed_by") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_review_decisions" ADD CONSTRAINT "code_review_decisions_tenant_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_review_decisions" ADD CONSTRAINT "code_review_decisions_issue_fk" FOREIGN KEY ("tenant_id","issue_id") REFERENCES "public"."issues"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_review_decisions" ADD CONSTRAINT "code_review_decisions_actor_fk" FOREIGN KEY ("tenant_id","actor_id") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "code_connections_project_idx" ON "code_connections" USING btree ("tenant_id","project_id");--> statement-breakpoint
CREATE INDEX "code_observations_link_idx" ON "code_observations" USING btree ("tenant_id","link_id","generation");--> statement-breakpoint
CREATE UNIQUE INDEX "code_pull_links_active_identity_unique" ON "code_pull_links" USING btree ("tenant_id","issue_id","connection_id","number") WHERE "code_pull_links"."active";--> statement-breakpoint
CREATE INDEX "code_pull_links_issue_idx" ON "code_pull_links" USING btree ("tenant_id","issue_id","active");--> statement-breakpoint
CREATE INDEX "code_review_decisions_issue_sequence_idx" ON "code_review_decisions" USING btree ("tenant_id","issue_id","sequence");
--> statement-breakpoint
CREATE FUNCTION guard_code_connection_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
    OR NEW.project_id IS DISTINCT FROM OLD.project_id
    OR NEW.provider IS DISTINCT FROM OLD.provider
    OR NEW.instance_url IS DISTINCT FROM OLD.instance_url
    OR NEW.repository IS DISTINCT FROM OLD.repository
    OR NEW.created_by IS DISTINCT FROM OLD.created_by
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Code connection identity is immutable' USING ERRCODE = '23514';
  END IF;
  IF NEW.row_version < OLD.row_version THEN
    RAISE EXCEPTION 'Code connection version cannot decrease' USING ERRCODE = '23514';
  END IF;
  IF ROW(NEW.name, NEW.credential_encrypted, NEW.reader_ids, NEW.target_branch, NEW.required_checks, NEW.checks_exemption_reason, NEW.enabled)
    IS DISTINCT FROM ROW(OLD.name, OLD.credential_encrypted, OLD.reader_ids, OLD.target_branch, OLD.required_checks, OLD.checks_exemption_reason, OLD.enabled)
    AND NEW.row_version <> OLD.row_version + 1 THEN
    RAISE EXCEPTION 'Code connection configuration update must advance version once' USING ERRCODE = '23514';
  END IF;
  IF ROW(NEW.name, NEW.credential_encrypted, NEW.reader_ids, NEW.target_branch, NEW.required_checks, NEW.checks_exemption_reason, NEW.enabled)
    IS NOT DISTINCT FROM ROW(OLD.name, OLD.credential_encrypted, OLD.reader_ids, OLD.target_branch, OLD.required_checks, OLD.checks_exemption_reason, OLD.enabled)
    AND NEW.row_version <> OLD.row_version THEN
    RAISE EXCEPTION 'Code connection check state must not advance configuration version' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER code_connection_identity_guard BEFORE UPDATE ON code_connections
FOR EACH ROW EXECUTE FUNCTION guard_code_connection_identity();
--> statement-breakpoint
CREATE FUNCTION guard_code_pull_link() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
    OR NEW.issue_id IS DISTINCT FROM OLD.issue_id
    OR NEW.connection_id IS DISTINCT FROM OLD.connection_id
    OR NEW.number IS DISTINCT FROM OLD.number
    OR NEW.linked_at IS DISTINCT FROM OLD.linked_at
    OR NEW.linked_by IS DISTINCT FROM OLD.linked_by THEN
    RAISE EXCEPTION 'Code pull link identity is immutable' USING ERRCODE = '23514';
  END IF;
  IF NOT OLD.active AND NEW IS DISTINCT FROM OLD THEN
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
CREATE TRIGGER code_pull_link_guard BEFORE UPDATE ON code_pull_links
FOR EACH ROW EXECUTE FUNCTION guard_code_pull_link();
--> statement-breakpoint
CREATE FUNCTION reject_code_review_history_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Code review evidence is immutable' USING ERRCODE = '23514';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER code_observations_immutable_update_guard BEFORE UPDATE ON code_observations
FOR EACH ROW EXECUTE FUNCTION reject_code_review_history_update();
--> statement-breakpoint
CREATE TRIGGER code_review_decisions_immutable_update_guard BEFORE UPDATE ON code_review_decisions
FOR EACH ROW EXECUTE FUNCTION reject_code_review_history_update();