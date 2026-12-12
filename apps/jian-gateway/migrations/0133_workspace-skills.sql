-- The legacy key was global even after the table acquired tenant_id.
ALTER TABLE "skills" DROP CONSTRAINT "skills_pkey";
--> statement-breakpoint
ALTER TABLE "skills" ADD CONSTRAINT "skills_tenant_id_name_pk" PRIMARY KEY ("tenant_id", "name");
--> statement-breakpoint
ALTER TABLE "skills" ADD COLUMN "available" boolean DEFAULT true NOT NULL;
--> statement-breakpoint
ALTER TABLE "skills" ADD COLUMN "revisions" jsonb DEFAULT '[]'::jsonb NOT NULL;
--> statement-breakpoint
ALTER TABLE "skills" ADD COLUMN "removed_at" timestamp with time zone;
--> statement-breakpoint
UPDATE "skills" AS skill SET "available" = false
FROM "gateway_settings" AS settings
WHERE settings."tenant_id" = skill."tenant_id" AND settings."key" = 'disabledSkills'
  AND jsonb_typeof(settings."value") = 'array' AND settings."value" ? skill."name";
