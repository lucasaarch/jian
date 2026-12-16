ALTER TABLE "jian"."agent_revisions" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE "jian"."agent_revisions" CASCADE;--> statement-breakpoint
ALTER TABLE "jian"."agents" DROP CONSTRAINT "agents_tenant_id_unique";--> statement-breakpoint
ALTER TABLE "jian"."agents" DROP CONSTRAINT "agents_version_positive";--> statement-breakpoint
ALTER TABLE "jian"."agents" DROP COLUMN "version";