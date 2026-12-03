-- What waits for a gateway: one row per bound tenant of each verified webhook (an `event`), and
-- one per binding a provider ended (an `unbound`). A row belongs to one key and one tenant, so the
-- link of one key never reads another's. `id` is the relay's event id, the one the ack names.
CREATE TABLE relay.outbox (
    id text PRIMARY KEY,
    key_id text NOT NULL REFERENCES relay.keys (id),
    tenant text NOT NULL,
    provider text NOT NULL,
    kind text NOT NULL CHECK (kind IN ('event', 'unbound')),
    -- An event's headers, only those its provider lets through, as `[[name, value], ...]`; a
    -- signature is never among them.
    headers jsonb NOT NULL DEFAULT '[]',
    -- An event's body, byte for byte as the provider sent it.
    body bytea NOT NULL DEFAULT ''::bytea,
    -- An unbound's binding and what happened to it (`UnboundReason`, snake_case).
    external_id text,
    reason text,
    -- By the relay's clock, so delivery's requeue and retention can be tested with a manual one.
    created_at timestamptz NOT NULL,
    -- Set by the link that takes a row and the gateway's ack.
    claimed_at timestamptz,
    claimed_by text,
    acked_at timestamptz,
    CHECK (
        (kind = 'event' AND external_id IS NULL AND reason IS NULL)
        OR (kind = 'unbound' AND external_id IS NOT NULL AND reason IS NOT NULL)
    )
);

-- The link claims a key's oldest rows that are not acked yet.
CREATE INDEX outbox_pending ON relay.outbox (key_id, created_at) WHERE acked_at IS NULL;

-- A binding the provider suspended stays, inert: no event is delivered to it until it resumes.
ALTER TABLE relay.bindings ADD COLUMN suspended_at timestamptz;
