-- Whether the names of a plugin's accounts are unique is the plugin's own declaration
-- (`Plugin::unique_account_names`); the store fills `unique_name` with `lower(name)` for an account
-- of such a plugin, and this index makes it a database invariant. It replaces the per-plugin
-- indexes of migrations 0024 and 0027, whose accounts keep their key.
ALTER TABLE connector_accounts ADD COLUMN unique_name text;

UPDATE connector_accounts SET unique_name = lower(name) WHERE plugin IN ('github', 'linear');

DROP INDEX IF EXISTS connector_accounts_github_name;
DROP INDEX IF EXISTS connector_accounts_linear_name;

CREATE UNIQUE INDEX connector_accounts_unique_name ON connector_accounts (plugin, unique_name)
    WHERE unique_name IS NOT NULL;
