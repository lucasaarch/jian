-- Plugins from Claude Code and Codex marketplaces. The gateway never reads GitHub: what is here
-- came from the Jian Cloud, which resolves a marketplace or a plugin at a commit.
--
-- `plugin_marketplaces`: the marketplaces the owner added. `snapshot` is the last marketplace the
-- Cloud answered (its entries), NULL until the first read; `last_error` is why the last read
-- failed, NULL after one that worked. A marketplace is named by its repository and the ref the
-- owner gave (NULL: the default branch).
CREATE TABLE plugin_marketplaces (
    id text PRIMARY KEY,
    seq bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
    repo text NOT NULL CHECK (repo ~ '^[A-Za-z0-9_.-]{1,100}/[A-Za-z0-9_.-]{1,100}$'),
    reference text CHECK (char_length(reference) BETWEEN 1 AND 255),
    name text CHECK (char_length(name) BETWEEN 1 AND 200),
    display_name text CHECK (char_length(display_name) <= 200),
    last_commit text CHECK (last_commit ~ '^[0-9a-f]{40}$'),
    snapshot jsonb,
    last_error text CHECK (char_length(last_error) <= 1000),
    fetched_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX plugin_marketplaces_repo_ref
    ON plugin_marketplaces (lower(repo), coalesce(reference, ''));

-- The two marketplaces every home starts with, the new and the existing alike: rows without a
-- snapshot, read from the Cloud the first time the list is shown. No call is made here.
INSERT INTO plugin_marketplaces (id, repo) VALUES
    ('pmk_claude_official', 'anthropics/claude-plugins-official'),
    ('pmk_openai_plugins', 'openai/plugins');

-- An installed plugin, pinned: the commit of the repository its files came from, and the bundle
-- exactly as installed with its hash. `latest_*` is what the marketplace pointed to at its last
-- refresh, so "update available" is a read, not a Cloud call. Removing the marketplace keeps the
-- install (it can no longer update): `marketplace_id` becomes NULL, its repo and name stay.
-- A plugin's name is unique in the home, because its skills are offered as `<plugin>:<skill>`.
CREATE TABLE plugin_installs (
    id text PRIMARY KEY,
    seq bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
    name text NOT NULL UNIQUE CHECK (name ~ '^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$'),
    marketplace_id text REFERENCES plugin_marketplaces (id) ON DELETE SET NULL,
    marketplace_name text NOT NULL CHECK (char_length(marketplace_name) BETWEEN 1 AND 200),
    marketplace_repo text NOT NULL,
    marketplace_ref text,
    marketplace_commit text NOT NULL CHECK (marketplace_commit ~ '^[0-9a-f]{40}$'),
    source_repo text NOT NULL,
    source_commit text NOT NULL CHECK (source_commit ~ '^[0-9a-f]{40}$'),
    bundle_hash text NOT NULL CHECK (bundle_hash ~ '^[0-9a-f]{64}$'),
    bundle jsonb NOT NULL,
    latest_commit text CHECK (latest_commit ~ '^[0-9a-f]{40}$'),
    latest_hash text CHECK (latest_hash ~ '^[0-9a-f]{64}$'),
    installed_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX plugin_installs_marketplace ON plugin_installs (marketplace_id);

-- A plugin's skills, apart from the library: they do not count toward its limit and are not
-- edited there. `files` holds the skill folder's other text files, path to text.
CREATE TABLE plugin_skills (
    install_id text NOT NULL REFERENCES plugin_installs (id) ON DELETE CASCADE,
    name text NOT NULL CHECK (name ~ '^[a-z0-9][a-z0-9_-]{0,63}$'),
    description text NOT NULL CHECK (btrim(description) <> ''),
    instructions text NOT NULL,
    files jsonb NOT NULL DEFAULT '{}',
    PRIMARY KEY (install_id, name)
);

-- The plugin skills switched off for an agent. On unless a row says off; a row goes with the
-- agent, or with the skill when an update or an uninstall removes it.
CREATE TABLE agent_plugin_skills_off (
    agent_id text NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
    install_id text NOT NULL,
    skill text NOT NULL,
    PRIMARY KEY (agent_id, install_id, skill),
    FOREIGN KEY (install_id, skill) REFERENCES plugin_skills (install_id, name) ON DELETE CASCADE
);
CREATE INDEX agent_plugin_skills_off_skill ON agent_plugin_skills_off (install_id, skill);

-- The MCP servers of an install are `mcp` accounts linked to it, each by the server's name in
-- the plugin (`plugin_server`), which is how an update finds the account to change in place. An
-- uninstall takes them with it (the store discards their secrets in the same transaction). A
-- hand-added server has neither.
ALTER TABLE connector_accounts
    ADD COLUMN plugin_install_id text REFERENCES plugin_installs (id) ON DELETE CASCADE,
    ADD COLUMN plugin_server text,
    ADD CONSTRAINT connector_accounts_plugin_server CHECK (
        (plugin_install_id IS NULL) = (plugin_server IS NULL));
CREATE UNIQUE INDEX connector_accounts_install_server
    ON connector_accounts (plugin_install_id, plugin_server) WHERE plugin_install_id IS NOT NULL;
