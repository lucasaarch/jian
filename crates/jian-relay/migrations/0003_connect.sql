-- The one-time handles of the connect flow. The provider's callback lands here with what its
-- redirect brought (the code among it), and the gateway swaps the handle for it once, within two
-- minutes. Only the SHA-256 of the handle is stored, like a key: the handle itself travels once,
-- in the browser's redirect to the gateway.
CREATE TABLE relay.handles (
    hash text PRIMARY KEY CHECK (hash ~ '^[0-9a-f]{64}$'),
    key_id text NOT NULL REFERENCES relay.keys (id),
    tenant text NOT NULL,
    provider text NOT NULL,
    -- The query of the provider's redirect, without the state, as `[[name, value], ...]`. It holds
    -- the authorization code, which is why a row lives two minutes and is deleted when used.
    query jsonb NOT NULL,
    -- The PKCE challenge the sign-in started with; the exchange checks the verifier against it.
    challenge text NOT NULL,
    expires_at timestamptz NOT NULL
);

-- Expired rows are swept by age.
CREATE INDEX handles_by_expiry ON relay.handles (expires_at);
