-- The relay's own schema. Nothing of the gateway's (`platform`, a tenant's) lives here, and no
-- role but the relay's own may touch it.
CREATE SCHEMA IF NOT EXISTS relay;

-- One row per relay key, the credential a gateway deployment presents. Only the SHA-256 of the
-- key is stored: the key itself is shown once, when it is issued.
CREATE TABLE relay.keys (
    id text PRIMARY KEY,
    label text NOT NULL,
    -- The origin a connect's `return_to` must sit under.
    origin text NOT NULL,
    hash text NOT NULL UNIQUE CHECK (hash ~ '^[0-9a-f]{64}$'),
    created_at timestamptz NOT NULL DEFAULT now(),
    revoked_at timestamptz
);
