-- What one agent chose about one connector account it reaches: switched off, or limited to some of
-- the account's tools. No row is no choice: the account is on, with every tool.
--
-- A row says nothing about reach: an account the agent no longer reaches (its scope changed) keeps
-- its row, and is not offered either way. The rows go with the agent or the account.
CREATE TABLE agent_connector_choices (
    agent_id text NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
    account_id text NOT NULL REFERENCES connector_accounts (id) ON DELETE CASCADE,
    enabled boolean NOT NULL DEFAULT true,
    -- The plugin's tool names the agent may have. NULL is every tool; an empty list is none.
    tools text[],
    PRIMARY KEY (agent_id, account_id)
);
CREATE INDEX agent_connector_choices_account ON agent_connector_choices (account_id);
