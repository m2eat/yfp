-- ADR 0001: remove tenant module lifecycle, release governance and retention tables (demo data only).
ALTER TABLE "deployment_instances" DROP CONSTRAINT "deployment_instance_generation";--> statement-breakpoint
ALTER TABLE "deployment_instances" DROP CONSTRAINT "deployment_instances_release_id_deployment_releases_id_fk";--> statement-breakpoint
DROP INDEX "deployment_instances_release_idx";--> statement-breakpoint
ALTER TABLE "deployment_instances" DROP COLUMN "release_id";--> statement-breakpoint
ALTER TABLE "deployment_instances" DROP COLUMN "generation";--> statement-breakpoint
ALTER TABLE "deployment_instances" ADD CONSTRAINT "deployment_instance_fence" CHECK ("deployment_instances"."fence" > 0);--> statement-breakpoint
DROP TABLE "deployment_artifact_tombstones" CASCADE;--> statement-breakpoint
DROP TABLE "deployment_controls" CASCADE;--> statement-breakpoint
DROP TABLE "deployment_release_steps" CASCADE;--> statement-breakpoint
DROP TABLE "deployment_releases" CASCADE;--> statement-breakpoint
DROP TABLE "tenant_module_bindings" CASCADE;--> statement-breakpoint
DROP TABLE "tenant_module_operations" CASCADE;--> statement-breakpoint
DROP TABLE "tenant_module_graphs" CASCADE;--> statement-breakpoint
DROP TABLE "tenant_history_policies" CASCADE;--> statement-breakpoint
DROP TABLE "tenant_purge_receipts" CASCADE;--> statement-breakpoint
DROP TABLE "tenant_purge_plans" CASCADE;--> statement-breakpoint
DROP TABLE "tenant_retention_reviews" CASCADE;--> statement-breakpoint
DROP TABLE "tenant_retirement_tombstones" CASCADE;--> statement-breakpoint
DROP FUNCTION "guard_tenant_module_binding"();--> statement-breakpoint
DROP FUNCTION "guard_tenant_module_graph"();--> statement-breakpoint
DROP FUNCTION "guard_tenant_module_operation"();
