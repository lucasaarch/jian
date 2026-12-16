CREATE SCHEMA "jian";
--> statement-breakpoint
CREATE TABLE "jian"."agent_revisions" (
	"tenant_id" text NOT NULL,
	"agent_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"name" text NOT NULL,
	"instructions" text NOT NULL,
	"avatar" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_revisions_tenant_id_agent_id_version_pk" PRIMARY KEY("tenant_id","agent_id","version"),
	CONSTRAINT "agent_revisions_version_positive" CHECK ("jian"."agent_revisions"."version" > 0)
);
--> statement-breakpoint
CREATE TABLE "jian"."agents" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"name" text NOT NULL,
	"instructions" text DEFAULT '' NOT NULL,
	"avatar" text,
	"version" integer DEFAULT 1 NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agents_tenant_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "agents_version_positive" CHECK ("jian"."agents"."version" > 0),
	CONSTRAINT "agents_avatar_format" CHECK ("jian"."agents"."avatar" IS NULL OR "jian"."agents"."avatar" LIKE 'bot:%' OR (
        octet_length("jian"."agents"."avatar") <= 100000 AND
        "jian"."agents"."avatar" ~ ('^data:image/(jpeg|png|webp)' || chr(59) || 'base64,[A-Za-z0-9+/]+={0,2}$')
      ))
);
--> statement-breakpoint
CREATE TABLE "jian"."tenant_tokens" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "tenant_tokens_hash_format" CHECK ("jian"."tenant_tokens"."token_hash" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "jian"."tenants" (
	"id" text PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"agent_setup_complete" boolean DEFAULT false NOT NULL,
	CONSTRAINT "tenants_id_format" CHECK ("jian"."tenants"."id" ~ '^[a-z0-9]{1,48}$')
);
--> statement-breakpoint
ALTER TABLE "jian"."agent_revisions" ADD CONSTRAINT "agent_revisions_agent_fk" FOREIGN KEY ("tenant_id","agent_id") REFERENCES "jian"."agents"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jian"."agents" ADD CONSTRAINT "agents_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "jian"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jian"."tenant_tokens" ADD CONSTRAINT "tenant_tokens_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "jian"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agents_tenant_created" ON "jian"."agents" USING btree ("tenant_id","created_at","id");--> statement-breakpoint
CREATE INDEX "tenant_tokens_tenant" ON "jian"."tenant_tokens" USING btree ("tenant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "tenant_tokens_one_active" ON "jian"."tenant_tokens" USING btree ("tenant_id") WHERE "jian"."tenant_tokens"."revoked_at" IS NULL;