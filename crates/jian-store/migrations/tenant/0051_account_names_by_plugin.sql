-- Which plugins want unique account names is the plugin's own declaration
-- (`Plugin::unique_account_names`), enforced by the store when an account is made or renamed.
-- The per-plugin indexes of migrations 0024 and 0027 are replaced by that check.
DROP INDEX IF EXISTS connector_accounts_github_name;
DROP INDEX IF EXISTS connector_accounts_linear_name;
