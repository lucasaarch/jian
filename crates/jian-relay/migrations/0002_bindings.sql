-- What a key's tenant is bound to at a provider: only the external id, never a token. G4.2 adds
-- the connect flow that writes these rows.
CREATE TABLE relay.bindings (
    id text PRIMARY KEY,
    key_id text NOT NULL REFERENCES relay.keys (id),
    tenant text NOT NULL,
    provider text NOT NULL,
    external_id text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (key_id, tenant, provider, external_id)
);

-- A webhook finds its bindings by provider and external id, across keys.
CREATE INDEX bindings_by_external ON relay.bindings (provider, external_id);
