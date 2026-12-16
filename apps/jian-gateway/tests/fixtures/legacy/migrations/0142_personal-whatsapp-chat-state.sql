CREATE TABLE "personal_whatsapp_chats" (
	"tenant_id" text NOT NULL,
	"channel_id" uuid NOT NULL,
	"chat" text NOT NULL,
	"unread_count" integer,
	"archived" boolean,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "personal_whatsapp_chats" ADD CONSTRAINT "personal_whatsapp_chats_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "personal_whatsapp_chats" ADD CONSTRAINT "personal_whatsapp_chats_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "personal_whatsapp_chat_identity" ON "personal_whatsapp_chats" USING btree ("tenant_id","channel_id","chat");