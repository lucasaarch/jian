-- A connect that has started and not finished: the person was sent to a service (or the relay)
-- and has not come back yet. Kept here, not in memory, so any instance can finish it.
--
-- `account_ref` is the unguessable reference the gateway minted at start. `verifier` is a PKCE
-- verifier or similar, so it is never plain: it is sealed with the tenant's data key like a vault
-- secret, bound to the tenant and the reference. `data` is never a secret. A row is taken once
-- (read and deleted together) and is dead after `expires_at`; expired rows are swept on the next
-- write.
CREATE TABLE pending_connects (
    account_ref text PRIMARY KEY CHECK (btrim(account_ref) <> ''),
    plugin text NOT NULL CHECK (btrim(plugin) <> ''),
    verifier bytea,
    return_to text NOT NULL,
    data jsonb NOT NULL DEFAULT '{}'::jsonb,
    expires_at timestamptz NOT NULL
);
CREATE INDEX pending_connects_expires ON pending_connects (expires_at);
