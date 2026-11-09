CREATE TABLE "person_board_preferences" (
	"tenant_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"card_fields" text[],
	"hidden_status_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"collapsed_status_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "person_board_preferences_tenant_id_person_id_project_id_pk" PRIMARY KEY("tenant_id","person_id","project_id"),
	CONSTRAINT "person_board_card_fields" CHECK ("person_board_preferences"."card_fields" is null or "person_board_preferences"."card_fields" <@ array['kind','priority','labels','assignee','due','module','milestone','estimate']::text[])
);
--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "card_fields" text[];--> statement-breakpoint
ALTER TABLE "person_board_preferences" ADD CONSTRAINT "person_board_preferences_tenant_id_project_id_projects_tenant_id_id_fk" FOREIGN KEY ("tenant_id","project_id") REFERENCES "public"."projects"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person_board_preferences" ADD CONSTRAINT "person_board_preferences_tenant_id_person_id_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","person_id") REFERENCES "public"."people"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "project_card_fields" CHECK ("projects"."card_fields" is null or "projects"."card_fields" <@ array['kind','priority','labels','assignee','due','module','milestone','estimate']::text[]);