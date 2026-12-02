-- Threads started from an item of a connected service, and claims that make a piece of work
-- happen once, for every plugin alike. They replace the tables that were one per provider
-- (`github_threads`, `linear_threads`, `github_reviews`), which are copied here and dropped.
--
-- `plugin_item_threads` links a thread to an item (`kind` and `item_id` are the plugin's own
-- words and encoding; the store reads nothing inside them) both ways: from the thread to what it
-- is about, and from the item to its threads. The agent of a thread is the one in its
-- participants. Item ids are matched without regard to case.
--
-- `plugin_claims` holds the keys a plugin has claimed for an account (`claim_once`).
--
-- Rows go with the thread and the connector account.
CREATE TABLE plugin_item_threads (
    plugin text NOT NULL,
    account_id text NOT NULL REFERENCES connector_accounts (id) ON DELETE CASCADE,
    kind text NOT NULL,
    item_id text NOT NULL,
    thread_id text NOT NULL REFERENCES threads (id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (plugin, account_id, kind, item_id, thread_id)
);

CREATE INDEX plugin_item_threads_item
    ON plugin_item_threads (plugin, account_id, kind, lower(item_id));
CREATE INDEX plugin_item_threads_thread ON plugin_item_threads (thread_id);

CREATE TABLE plugin_claims (
    plugin text NOT NULL,
    account_id text NOT NULL REFERENCES connector_accounts (id) ON DELETE CASCADE,
    key text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (plugin, account_id, key)
);

-- The GitHub plugin names an item `owner/name#number` in lower case, and its kinds
-- `pull_request` and `issue`.
INSERT INTO plugin_item_threads (plugin, account_id, kind, item_id, thread_id, created_at)
SELECT 'github', account_id,
       CASE kind WHEN 'pull' THEN 'pull_request' ELSE 'issue' END,
       lower(repo) || '#' || number, thread_id, created_at
FROM github_threads;

-- The Linear plugin names an item by Linear's own id of the issue. The identifier shown when a
-- thread started (`linear_threads.identifier`) is not kept.
INSERT INTO plugin_item_threads (plugin, account_id, kind, item_id, thread_id, created_at)
SELECT 'linear', account_id, 'issue', issue_id, thread_id, created_at
FROM linear_threads;

-- A review claim is `review:{agent}:{owner/name}#{number}@{head commit}`.
INSERT INTO plugin_claims (plugin, account_id, key, created_at)
SELECT 'github', account_id,
       'review:' || agent_id || ':' || lower(repo) || '#' || pull_number || '@' || head_sha,
       requested_at
FROM github_reviews;

DROP TABLE github_threads;
DROP TABLE linear_threads;
DROP TABLE github_reviews;
