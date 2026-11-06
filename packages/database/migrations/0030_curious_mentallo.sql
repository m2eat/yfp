ALTER TABLE "issues" ADD COLUMN "workflow" jsonb DEFAULT '{"preset":"strict","contractVersion":1,"scenarioVersion":1}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "scenario" jsonb DEFAULT '{"version":1,"preset":"strict","defaultView":"table","visibleFields":["priority","targetDate","acceptance"],"enabledChecks":["overdue","blocked","unassigned","intake","review","capacity","dependency","report"]}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "issues" ADD CONSTRAINT "issue_workflow" CHECK (jsonb_typeof("issues"."workflow") = 'object'
    and "issues"."workflow" ?& array['preset','contractVersion','scenarioVersion']
    and "issues"."workflow" - array['preset','contractVersion','scenarioVersion'] = '{}'::jsonb
    and "issues"."workflow"->>'preset' in ('strict','simple') and "issues"."workflow"->'contractVersion' = '1'::jsonb
    and jsonb_typeof("issues"."workflow"->'scenarioVersion') = 'number' and ("issues"."workflow"->>'scenarioVersion') ~ '^[1-9][0-9]*$');--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "project_scenario" CHECK (jsonb_typeof("projects"."scenario") = 'object'
    and "projects"."scenario" ?& array['version','preset','defaultView','visibleFields','enabledChecks']
    and "projects"."scenario" - array['version','preset','defaultView','visibleFields','enabledChecks'] = '{}'::jsonb
    and jsonb_typeof("projects"."scenario"->'version') = 'number' and ("projects"."scenario"->>'version') ~ '^[1-9][0-9]*$'
    and "projects"."scenario"->>'preset' in ('strict','simple') and "projects"."scenario"->>'defaultView' in ('table','board','gantt')
    and jsonb_typeof("projects"."scenario"->'visibleFields') = 'array' and "projects"."scenario"->'visibleFields' <@ '["priority","targetDate","acceptance"]'::jsonb
    and jsonb_typeof("projects"."scenario"->'enabledChecks') = 'array' and "projects"."scenario"->'enabledChecks' <@ '["overdue","blocked","unassigned","intake","review","capacity","dependency","report"]'::jsonb
    and ("projects"."scenario"->>'preset' <> 'strict' or "projects"."scenario"->'visibleFields' ? 'acceptance'));