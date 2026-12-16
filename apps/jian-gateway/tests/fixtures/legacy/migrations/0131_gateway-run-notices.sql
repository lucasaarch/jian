ALTER TABLE "gateway_change_events" ADD COLUMN "notice" text;
--> statement-breakpoint
CREATE FUNCTION publish_gateway_change(
  event_tenant text, event_resource text, event_action text, event_id uuid, event_agent uuid, event_notice text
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

  INSERT INTO gateway_change_events (tenant_id, cursor, resource, action, resource_id, agent_id, notice)
  VALUES (event_tenant, next_cursor, event_resource, event_action, event_id, event_agent, event_notice);

  DELETE FROM gateway_change_events
  WHERE tenant_id = event_tenant AND cursor <= next_cursor - 1024;

  -- Notifications wake readers; the committed log is the source of truth.
  PERFORM pg_notify('jian_gateway_changes', event_tenant);
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION publish_gateway_change(
  event_tenant text, event_resource text, event_action text, event_id uuid, event_agent uuid
) RETURNS void LANGUAGE sql SET search_path = pg_catalog, public AS $$
  SELECT publish_gateway_change(event_tenant, event_resource, event_action, event_id, event_agent, NULL::text);
$$;
--> statement-breakpoint
CREATE FUNCTION capture_run_gateway_change() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  changed record;
  action text;
  notice text;
BEGIN
  CASE TG_OP
    WHEN 'INSERT' THEN changed := NEW; action := 'created';
    WHEN 'UPDATE' THEN changed := NEW; action := 'updated';
    WHEN 'DELETE' THEN changed := OLD; action := 'deleted';
  END CASE;
  IF NOT EXISTS (
    SELECT 1 FROM sessions
    WHERE tenant_id = changed.tenant_id AND id = changed.session_id AND channel = 'llm'
  ) THEN
    RETURN NULL;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF OLD.status IS DISTINCT FROM NEW.status AND NEW.status IN ('completed', 'waiting', 'failed') THEN
      notice := NEW.status::text;
    END IF;
  END IF;

  -- Turn saves write their messages and run in the same transaction.
  PERFORM publish_gateway_change(
    changed.tenant_id, 'conversations', 'updated', changed.session_id, changed.profile_id, notice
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
  RETURN NULL;
END;
$$;
--> statement-breakpoint
DROP TRIGGER runs_gateway_change ON runs;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER runs_gateway_change
AFTER INSERT OR UPDATE OR DELETE ON runs DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION capture_run_gateway_change();
