CREATE TABLE "tenants" (
  "id" text PRIMARY KEY NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "tenants_id_format" CHECK ("id" ~ '^[a-z0-9]{1,48}$')
);
--> statement-breakpoint
INSERT INTO "tenants" ("id") VALUES ('local');
--> statement-breakpoint
CREATE TABLE "tenant_tokens" (
  "token_hash" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "revoked_at" timestamp with time zone,
  CONSTRAINT "tenant_tokens_hash_format" CHECK ("token_hash" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "tenant_tokens_tenant_id_tenants_id_fk"
    FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX "tenant_tokens_tenant" ON "tenant_tokens" USING btree ("tenant_id");
--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "tenant_id" text;
--> statement-breakpoint
UPDATE "agents" SET "tenant_id" = 'local';
--> statement-breakpoint
ALTER TABLE "agents" ALTER COLUMN "tenant_id" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "agents"
  ADD CONSTRAINT "agents_tenant_id_tenants_id_fk"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE cascade;
--> statement-breakpoint
CREATE INDEX "agents_tenant_created" ON "agents" USING btree ("tenant_id", "created_at");
