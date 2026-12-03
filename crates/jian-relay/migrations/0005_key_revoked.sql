-- Tells every relay instance that a key was revoked, so the link sockets it has open close at
-- once. It is a trigger and not a NOTIFY in the store's code because the key is revoked by
-- whoever holds `UPDATE` on `relay.keys` (the control plane's own role); this fires for any of
-- them. The function runs as its caller: `pg_notify` needs no privilege.
CREATE FUNCTION relay.notify_key_revoked() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    PERFORM pg_notify('relay_key_revoked', NEW.id);
    RETURN NULL;
END;
$$;

CREATE TRIGGER key_revoked
AFTER UPDATE OF revoked_at ON relay.keys
FOR EACH ROW
WHEN (OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL)
EXECUTE FUNCTION relay.notify_key_revoked();
