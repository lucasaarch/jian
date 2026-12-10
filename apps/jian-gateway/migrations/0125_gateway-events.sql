CREATE TABLE "gateway_change_events" (
	"tenant_id" text NOT NULL,
	"cursor" bigint NOT NULL,
	"resource" text NOT NULL,
	"action" text NOT NULL,
	"resource_id" uuid,
	"agent_id" uuid,
	CONSTRAINT "gateway_change_events_tenant_id_cursor_pk" PRIMARY KEY("tenant_id","cursor"),
	CONSTRAINT "gateway_change_events_resource" CHECK ("gateway_change_events"."resource" IN ('agents', 'providers', 'conversations', 'usage')),
	CONSTRAINT "gateway_change_events_action" CHECK ("gateway_change_events"."action" IN ('created', 'updated', 'deleted'))
);
--> statement-breakpoint
CREATE TABLE "gateway_event_cursors" (
	"tenant_id" text PRIMARY KEY NOT NULL,
	"cursor" bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE "gateway_change_events" ADD CONSTRAINT "gateway_change_events_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gateway_event_cursors" ADD CONSTRAINT "gateway_event_cursors_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE FUNCTION publish_gateway_change(
  event_tenant text, event_resource text, event_action text, event_id uuid, event_agent uuid
) RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  next_cursor bigint;
BEGIN
  -- Tenant deletion also removes its feed. Cascaded resource deletes cannot recreate it.
  IF NOT EXISTS (SELECT 1 FROM tenants WHERE id = event_tenant) THEN
    RETURN;
  END IF;

  -- This row is locked through commit, so later cursors cannot become visible first.
  INSERT INTO gateway_event_cursors (tenant_id, cursor) VALUES (event_tenant, 1)
  ON CONFLICT (tenant_id) DO UPDATE SET cursor = gateway_event_cursors.cursor + 1
  RETURNING cursor INTO next_cursor;

  INSERT INTO gateway_change_events (tenant_id, cursor, resource, action, resource_id, agent_id)
  VALUES (event_tenant, next_cursor, event_resource, event_action, event_id, event_agent);

  DELETE FROM gateway_change_events
  WHERE tenant_id = event_tenant AND cursor <= next_cursor - 1024;

  -- Notifications wake readers; the committed log is the source of truth.
  PERFORM pg_notify('jian_gateway_changes', event_tenant);
END;
$$;
--> statement-breakpoint
CREATE FUNCTION capture_gateway_change() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  changed record;
  action text;
  account_id uuid;
BEGIN
  CASE TG_OP
    WHEN 'INSERT' THEN changed := NEW; action := 'created';
    WHEN 'UPDATE' THEN changed := NEW; action := 'updated';
    WHEN 'DELETE' THEN changed := OLD; action := 'deleted';
  END CASE;

  CASE TG_TABLE_NAME
    WHEN 'agents' THEN
      PERFORM publish_gateway_change(changed.tenant_id, 'agents', action, changed.id, NULL);

    WHEN 'providers' THEN
      IF TG_OP = 'UPDATE' THEN
        IF OLD IS NOT DISTINCT FROM NEW THEN RETURN NULL; END IF;
        IF OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL THEN action := 'deleted'; END IF;
      END IF;
      PERFORM publish_gateway_change(changed.tenant_id, 'providers', action, changed.id, NULL);

    WHEN 'gateway_secrets' THEN
      -- Only provider credentials correspond to an exposed resource. Never read the envelope.
      IF changed.name !~* '^provider:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN
        RETURN NULL;
      END IF;
      account_id := substring(changed.name FROM 10)::uuid;
      IF EXISTS (
        SELECT 1 FROM providers
        WHERE tenant_id = changed.tenant_id AND id = account_id AND revoked_at IS NULL
      ) THEN
        PERFORM publish_gateway_change(changed.tenant_id, 'providers', 'updated', account_id, NULL);
      END IF;

    WHEN 'sessions' THEN
      IF TG_OP = 'UPDATE' THEN
        IF OLD.channel = 'llm' AND NEW.channel <> 'llm' THEN
          changed := OLD;
          action := 'deleted';
        ELSIF OLD.channel <> 'llm' AND NEW.channel = 'llm' THEN
          action := 'created';
        END IF;
      END IF;
      IF changed.channel = 'llm' THEN
        PERFORM publish_gateway_change(
          changed.tenant_id, 'conversations', action, changed.id, changed.profile_id
        );
        IF action = 'deleted' THEN
          -- Completed runs that cascade with the session disappear from usage reports.
          PERFORM publish_gateway_change(changed.tenant_id, 'usage', 'updated', NULL, changed.profile_id);
        END IF;
      END IF;

    WHEN 'runs' THEN
      IF NOT EXISTS (
        SELECT 1 FROM sessions
        WHERE tenant_id = changed.tenant_id AND id = changed.session_id AND channel = 'llm'
      ) THEN
        RETURN NULL;
      END IF;

      -- Turn saves write their messages and run in the same transaction.
      PERFORM publish_gateway_change(
        changed.tenant_id, 'conversations', 'updated', changed.session_id, changed.profile_id
      );

      IF TG_OP = 'UPDATE' THEN
        IF OLD.status <> 'completed' AND NEW.status = 'completed' THEN
          action := 'created';
        ELSIF OLD.status = 'completed' AND NEW.status <> 'completed' THEN
          action := 'deleted';
        ELSIF NEW.status <> 'completed' OR (
          OLD.usage IS NOT DISTINCT FROM NEW.usage AND OLD.model IS NOT DISTINCT FROM NEW.model
        ) THEN
          RETURN NULL;
        END IF;
      ELSIF changed.status <> 'completed' THEN
        RETURN NULL;
      END IF;
      PERFORM publish_gateway_change(changed.tenant_id, 'usage', action, changed.id, changed.profile_id);
  END CASE;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
-- Acquire the feed lock at commit, after the transaction has updated its resource rows.
CREATE CONSTRAINT TRIGGER agents_gateway_change
AFTER INSERT OR UPDATE OR DELETE ON agents DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION capture_gateway_change();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER providers_gateway_change
AFTER INSERT OR UPDATE OR DELETE ON providers DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION capture_gateway_change();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER gateway_secrets_gateway_change
AFTER INSERT OR UPDATE OR DELETE ON gateway_secrets DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION capture_gateway_change();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER sessions_gateway_change
AFTER INSERT OR UPDATE OR DELETE ON sessions DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION capture_gateway_change();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER runs_gateway_change
AFTER INSERT OR UPDATE OR DELETE ON runs DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION capture_gateway_change();
