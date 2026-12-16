DROP INDEX "providers_active_per_kind_auth";--> statement-breakpoint
CREATE UNIQUE INDEX "providers_active_per_kind_auth" ON "providers" USING btree ("tenant_id", "kind", coalesce("auth_mode", 'api')) WHERE "revoked_at" IS NULL AND "active";
