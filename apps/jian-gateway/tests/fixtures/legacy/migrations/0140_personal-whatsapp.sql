CREATE TABLE "personal_whatsapp_messages" (
	"tenant_id" text NOT NULL,
	"channel_id" uuid NOT NULL,
	"chat" text NOT NULL,
	"message_id" text NOT NULL,
	"envelope" jsonb NOT NULL,
	"received_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
DROP INDEX "channels_live_per_type";--> statement-breakpoint
ALTER TABLE "channels" ADD COLUMN "personal" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "personal_whatsapp_messages" ADD CONSTRAINT "personal_whatsapp_messages_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "personal_whatsapp_messages" ADD CONSTRAINT "personal_whatsapp_messages_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "personal_whatsapp_message_identity" ON "personal_whatsapp_messages" USING btree ("tenant_id","channel_id","chat","message_id");--> statement-breakpoint
CREATE INDEX "personal_whatsapp_message_history" ON "personal_whatsapp_messages" USING btree ("tenant_id","channel_id","chat","received_at");--> statement-breakpoint
CREATE UNIQUE INDEX "channels_live_per_type" ON "channels" USING btree ("profile_id","type","personal") WHERE "channels"."revoked_at" is null;