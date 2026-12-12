CREATE TABLE "agent_memory_versions" (
	"tenant_id" text NOT NULL,
	"agent_id" uuid PRIMARY KEY NOT NULL,
	"version" integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE "gateway_change_events" DROP CONSTRAINT "gateway_change_events_resource";--> statement-breakpoint
ALTER TABLE "agent_memory_versions" ADD CONSTRAINT "agent_memory_versions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_memory_versions" ADD CONSTRAINT "agent_memory_versions_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gateway_change_events" ADD CONSTRAINT "gateway_change_events_resource" CHECK ("gateway_change_events"."resource" IN ('agents', 'providers', 'conversations', 'usage', 'memories'));
--> statement-breakpoint
-- New versions must come after the highest version this agent has already issued.
INSERT INTO "agent_memory_versions" ("tenant_id", "agent_id", "version")
SELECT agents.tenant_id, agents.id, max(memories.version)
FROM memories
JOIN agents ON agents.id = memories.profile_id AND agents.tenant_id = memories.tenant_id
GROUP BY agents.tenant_id, agents.id;
