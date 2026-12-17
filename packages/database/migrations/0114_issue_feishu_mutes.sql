-- A person silencing one work item on Feishu; the in-app inbox still gets everything.
CREATE TABLE "issue_feishu_mutes" (
	"tenant_id" uuid NOT NULL,
	"issue_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "issue_feishu_mutes_tenant_id_issue_id_person_id_pk" PRIMARY KEY("tenant_id","issue_id","person_id")
);
--> statement-breakpoint
ALTER TABLE "issue_feishu_mutes" ADD CONSTRAINT "issue_feishu_mutes_tenant_id_issue_id_issues_tenant_id_id_fk" FOREIGN KEY ("tenant_id","issue_id") REFERENCES "public"."issues"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_feishu_mutes" ADD CONSTRAINT "issue_feishu_mutes_tenant_id_person_id_people_tenant_id_id_fk" FOREIGN KEY ("tenant_id","person_id") REFERENCES "public"."people"("tenant_id","id") ON DELETE cascade ON UPDATE no action;