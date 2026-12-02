-- A home has one person, its owner, and the gateway knows tenants and tokens, not people. The
-- accounts, how they signed in, the memberships and the invitations go, in the order their
-- foreign keys ask for.

-- A session used to name the account it acted as; its `subject_id` is that account's id, which
-- no lookup accepts any more (a session's is `owner`). End them before the column goes.
DELETE FROM api_tokens WHERE kind = 'session' AND subject_id <> 'owner';

DROP TABLE invites;
DROP TABLE login_states;
DROP TABLE login_links;
DROP TABLE members;
-- The index `api_tokens_account` and the foreign key to `accounts` go with the column.
ALTER TABLE api_tokens DROP COLUMN account_id;
DROP TABLE credentials;
DROP TABLE accounts;
