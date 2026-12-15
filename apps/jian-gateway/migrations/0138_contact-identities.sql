ALTER TABLE "contacts" ADD COLUMN "person_id" uuid;--> statement-breakpoint
CREATE INDEX "contacts_person" ON "contacts" USING btree ("tenant_id","profile_id","person_id") WHERE "contacts"."person_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "contacts_avatar_refresh" ON "contacts" USING btree ("avatar_checked_at") WHERE "contacts"."status" <> 'blocked';