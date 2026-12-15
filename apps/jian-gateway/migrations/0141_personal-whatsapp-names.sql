CREATE TABLE "personal_whatsapp_names" (
	"tenant_id" text NOT NULL,
	"channel_id" uuid NOT NULL,
	"chat" text NOT NULL,
	"envelope" jsonb NOT NULL,
	"priority" integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE "personal_whatsapp_names" ADD CONSTRAINT "personal_whatsapp_names_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "personal_whatsapp_names" ADD CONSTRAINT "personal_whatsapp_names_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "personal_whatsapp_name_identity" ON "personal_whatsapp_names" USING btree ("tenant_id","channel_id","chat");