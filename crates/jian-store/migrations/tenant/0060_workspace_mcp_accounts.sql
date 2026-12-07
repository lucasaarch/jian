-- Keep the account IDs, their vault credentials and each agent's tool choices. An MCP server
-- belongs to the workspace, including a server whose browser sign-in is still in flight.
DELETE FROM connector_account_agents AS links
USING connector_accounts AS accounts
WHERE links.account_id = accounts.id AND accounts.plugin = 'mcp';

UPDATE connector_accounts SET scope = 'shared' WHERE plugin = 'mcp' AND scope = 'agents';
UPDATE pending_connects SET agents = NULL WHERE plugin = 'mcp' AND agents IS NOT NULL;

ALTER TABLE connector_accounts ADD CONSTRAINT mcp_accounts_are_shared
    CHECK (plugin <> 'mcp' OR scope = 'shared');
ALTER TABLE pending_connects ADD CONSTRAINT mcp_pending_connects_are_shared
    CHECK (plugin <> 'mcp' OR agents IS NULL);
