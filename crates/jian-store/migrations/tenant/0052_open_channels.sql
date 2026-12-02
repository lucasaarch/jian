-- Channels are an open set: the gateway's registry says which exist, and the database only
-- checks that a name is shaped like one. The closed provider lists of 0028 and 0030 go.
ALTER TABLE channel_accounts
    DROP CONSTRAINT channel_accounts_provider_check,
    ADD CONSTRAINT channel_accounts_provider_check CHECK (provider ~ '^[a-z0-9_]{1,32}$');

ALTER TABLE person_identities
    DROP CONSTRAINT person_identities_channel_check,
    ADD CONSTRAINT person_identities_channel_check CHECK (channel ~ '^[a-z0-9_]{1,32}$');

ALTER TABLE identity_link_requests
    DROP CONSTRAINT identity_link_requests_channel_check,
    ADD CONSTRAINT identity_link_requests_channel_check CHECK (channel ~ '^[a-z0-9_]{1,32}$');

-- Whether an agent may hold several accounts on a channel, each at its own address, is the
-- channel's declaration, recorded on the account when it is made. It replaces the indexes of
-- 0031, which named one provider. Accounts made before this column that were on the one channel
-- 0031 singled out keep the behaviour they had.
ALTER TABLE channel_accounts ADD COLUMN multi_account boolean NOT NULL DEFAULT false;
UPDATE channel_accounts SET multi_account = true WHERE provider = 'slack';

DROP INDEX channel_accounts_one_non_slack_provider;
DROP INDEX channel_accounts_one_slack_installation_per_agent;
DROP INDEX channel_accounts_slack_workspace_lookup;

CREATE UNIQUE INDEX channel_accounts_one_per_provider
    ON channel_accounts (agent_id, provider)
    WHERE NOT multi_account;

CREATE UNIQUE INDEX channel_accounts_one_per_address
    ON channel_accounts (agent_id, provider, provider_address)
    WHERE multi_account AND provider_address IS NOT NULL;

CREATE INDEX channel_accounts_by_address
    ON channel_accounts (provider, provider_address, agent_id)
    WHERE provider_address IS NOT NULL;
