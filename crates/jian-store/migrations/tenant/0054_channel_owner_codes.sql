-- A one-time code that names the agent's creator on a channel account made without their address
-- (nobody knows their Telegram id). The creator opens the account's chat and sends
-- `/start <code>`; whoever sends it first, before it expires, becomes the account's owner, and the
-- code is gone. Only its hash is kept: it is worth an identity. One live code per account; asking
-- again replaces it.
CREATE TABLE channel_owner_codes (
    account_id text PRIMARY KEY REFERENCES channel_accounts (id) ON DELETE CASCADE,
    code_hash text NOT NULL,
    expires_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
