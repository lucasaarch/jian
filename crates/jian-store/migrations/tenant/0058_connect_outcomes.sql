-- How a connect ended. The person finishes it in their browser, at the gateway's callback page,
-- so the screen that started it learns the result here: the account it made (or signed in to
-- again), or why it failed, in words for the person. Never a secret.
--
-- One row per finished reference, readable until `expires_at`; expired rows are swept on the next
-- write.
CREATE TABLE connect_outcomes (
    account_ref text PRIMARY KEY CHECK (btrim(account_ref) <> ''),
    plugin text NOT NULL CHECK (btrim(plugin) <> ''),
    account_id text,
    message text CHECK (char_length(message) <= 1000),
    expires_at timestamptz NOT NULL,
    CHECK ((account_id IS NULL) <> (message IS NULL))
);
CREATE INDEX connect_outcomes_expires ON connect_outcomes (expires_at);
