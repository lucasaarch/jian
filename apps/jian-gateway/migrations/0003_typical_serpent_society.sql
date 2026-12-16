CREATE TYPE "jian"."provider_device_login_status" AS ENUM('pending', 'connected', 'failed');--> statement-breakpoint
CREATE TYPE "jian"."provider_kind" AS ENUM('openai', 'anthropic', 'google', 'openrouter', 'groq', 'xai', 'openai-compatible', 'replicate');--> statement-breakpoint
CREATE TYPE "jian"."provider_mode" AS ENUM('api', 'subscription');--> statement-breakpoint
CREATE TABLE "jian"."provider_device_logins" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"account_id" uuid,
	"challenge" "bytea",
	"interval_ms" integer NOT NULL,
	"next_poll_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"status" "jian"."provider_device_login_status" DEFAULT 'pending' NOT NULL,
	"result_account_id" uuid,
	"error" text
);
--> statement-breakpoint
CREATE TABLE "jian"."providers" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"kind" "jian"."provider_kind" NOT NULL,
	"mode" "jian"."provider_mode" NOT NULL,
	"label" text NOT NULL,
	"base_url" text,
	"active" boolean DEFAULT true NOT NULL,
	"credential" "bytea" NOT NULL,
	"credential_version" uuid DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "jian"."provider_device_logins" ADD CONSTRAINT "provider_device_logins_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "jian"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jian"."providers" ADD CONSTRAINT "providers_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "jian"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "provider_device_logins_tenant_status" ON "jian"."provider_device_logins" USING btree ("tenant_id","status");--> statement-breakpoint
CREATE INDEX "provider_device_logins_poll" ON "jian"."provider_device_logins" USING btree ("status","next_poll_at");--> statement-breakpoint
CREATE INDEX "provider_device_logins_expiration" ON "jian"."provider_device_logins" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "providers_tenant_created" ON "jian"."providers" USING btree ("tenant_id","created_at","id");--> statement-breakpoint
CREATE UNIQUE INDEX "providers_active_per_kind_mode" ON "jian"."providers" USING btree ("tenant_id","kind","mode") WHERE "jian"."providers"."active";