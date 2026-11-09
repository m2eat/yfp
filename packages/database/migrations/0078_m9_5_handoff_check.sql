ALTER TABLE "agent_management_actions" DROP CONSTRAINT "agent_management_action_kind";--> statement-breakpoint
ALTER TABLE "projects" DROP CONSTRAINT "project_scenario";--> statement-breakpoint
ALTER TABLE "projects" ALTER COLUMN "scenario" SET DEFAULT '{"version":1,"preset":"strict","defaultView":"table","visibleFields":["priority","targetDate","acceptance"],"enabledChecks":["overdue","blocked","unassigned","intake","review","capacity","dependency","report","handoff"]}'::jsonb;--> statement-breakpoint
ALTER TABLE "agent_management_actions" ADD CONSTRAINT "agent_management_action_kind" CHECK ("agent_management_actions"."kind" in ('overdue','blocked','unassigned','intake','review','capacity','dependency','report','handoff'));--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "project_scenario" CHECK (jsonb_typeof("projects"."scenario") = 'object'
    and "projects"."scenario" ?& array['version','preset','defaultView','visibleFields','enabledChecks']
    and "projects"."scenario" - array['version','preset','defaultView','visibleFields','enabledChecks'] = '{}'::jsonb
    and jsonb_typeof("projects"."scenario"->'version') = 'number' and ("projects"."scenario"->>'version') ~ '^[1-9][0-9]*$'
    and "projects"."scenario"->>'preset' in ('strict','simple') and "projects"."scenario"->>'defaultView' in ('table','board','gantt')
    and jsonb_typeof("projects"."scenario"->'visibleFields') = 'array' and "projects"."scenario"->'visibleFields' <@ '["priority","targetDate","acceptance"]'::jsonb
    and jsonb_typeof("projects"."scenario"->'enabledChecks') = 'array' and "projects"."scenario"->'enabledChecks' <@ '["overdue","blocked","unassigned","intake","review","capacity","dependency","report","handoff"]'::jsonb
    and ("projects"."scenario"->>'preset' <> 'strict' or "projects"."scenario"->'visibleFields' ? 'acceptance'));--> statement-breakpoint
-- A new check, on by default like the others; projects can switch it off in their scenario.
UPDATE "projects" SET "scenario" = jsonb_set("scenario", '{enabledChecks}', ("scenario"->'enabledChecks') || '["handoff"]'::jsonb)
WHERE NOT ("scenario"->'enabledChecks' ? 'handoff');
