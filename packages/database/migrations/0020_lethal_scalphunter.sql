ALTER TABLE "module_invocations" DROP CONSTRAINT "module_invocations_tenant_id_tenant_module_graphs_tenant_id_fk";
--> statement-breakpoint
ALTER TABLE "module_invocations" DROP CONSTRAINT "module_invocations_tenant_id_actor_id_people_tenant_id_id_fk";
--> statement-breakpoint
ALTER TABLE "module_invocations" ADD CONSTRAINT "module_invocations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;