-- A home has one person, its owner. Who may see what, who made it and who wrote it are no
-- longer asked, so the grants, the viewers and the columns that named a person go.

-- Two of those columns still carried one bit, kept here without the person: whether the owner
-- started a thread, and whether the owner (and not the agent) set an objective.
ALTER TABLE threads ADD COLUMN owner_started boolean NOT NULL DEFAULT false;
UPDATE threads SET owner_started = true WHERE created_by IS NOT NULL;
ALTER TABLE threads DROP COLUMN created_by;

ALTER TABLE objectives ADD COLUMN set_by_owner boolean NOT NULL DEFAULT false;
UPDATE objectives SET set_by_owner = true WHERE set_by IS NOT NULL;
ALTER TABLE objectives DROP COLUMN set_by;

-- Who may see an agent, a project or an artifact, and who may do more than the rest.
DROP TABLE agent_viewers;
DROP TABLE project_viewers;
DROP TABLE member_grants;
DROP TABLE artifact_members;
ALTER TABLE agents DROP COLUMN visibility;
ALTER TABLE projects DROP COLUMN visibility;

-- An artifact is the owner's, or has a public link: `external`. Its `owner_member` index goes
-- with the column.
UPDATE artifacts SET visibility = 'owner' WHERE visibility IN ('members', 'workspace');
ALTER TABLE artifacts DROP CONSTRAINT artifacts_visibility_check;
ALTER TABLE artifacts
    ADD CONSTRAINT artifacts_visibility_check CHECK (visibility IN ('owner', 'external'));
ALTER TABLE artifacts DROP COLUMN owner_member;

-- A thread's people are its agents and, in a channel, the outside contacts. The index of
-- "the threads of member X" and the one-of-three check go with the column.
DELETE FROM thread_participants WHERE account_id IS NOT NULL;
ALTER TABLE thread_participants DROP COLUMN account_id;
ALTER TABLE thread_participants
    ADD CONSTRAINT thread_participants_who
    CHECK ((agent_id IS NOT NULL)::int + (external_id IS NOT NULL)::int = 1);

-- A message of `member` kind is the owner's, with no id. The generated key and the index that
-- reads it are written again without the account.
DROP INDEX messages_client_key;
ALTER TABLE messages DROP COLUMN author_key;
ALTER TABLE messages DROP COLUMN author_account;
ALTER TABLE messages
    ADD COLUMN author_key text GENERATED ALWAYS AS (
        author_kind || ':' || COALESCE(author_agent, author_external_id, '')
    ) STORED,
    ADD CONSTRAINT messages_author_shape CHECK (
        (author_kind = 'member' AND author_agent IS NULL AND author_external_id IS NULL)
        OR (author_kind = 'agent' AND author_agent IS NOT NULL AND author_external_id IS NULL)
        OR (author_kind = 'external' AND author_external_id IS NOT NULL
            AND author_external_label IS NOT NULL AND author_agent IS NULL)
        OR (author_kind = 'system' AND author_agent IS NULL AND author_external_id IS NULL)
    );
CREATE UNIQUE INDEX messages_client_key
    ON messages (thread_id, author_key, client_key) WHERE client_key IS NOT NULL;

-- An artifact an agent made names the agent; the owner's names nobody. A version of `member`
-- kind is the owner's, with no id.
ALTER TABLE artifacts DROP COLUMN created_by_account;
ALTER TABLE artifact_versions ALTER COLUMN author_id DROP NOT NULL;
UPDATE artifact_versions SET author_id = NULL WHERE author_kind = 'member';
ALTER TABLE artifact_versions
    ADD CONSTRAINT artifact_versions_author_shape
    CHECK ((author_kind = 'agent') = (author_id IS NOT NULL));

-- Who made it, who changed it, who uploaded it, who started it.
ALTER TABLE agents DROP COLUMN created_by;
ALTER TABLE projects DROP COLUMN created_by;
ALTER TABLE schedules DROP COLUMN created_by;
ALTER TABLE channel_accounts DROP COLUMN created_by;
ALTER TABLE connector_accounts DROP COLUMN created_by;
ALTER TABLE skills DROP COLUMN created_by, DROP COLUMN updated_by;
ALTER TABLE skill_versions DROP COLUMN authored_by;
ALTER TABLE artifact_folders DROP COLUMN created_by;
ALTER TABLE project_files DROP COLUMN uploaded_by;
ALTER TABLE attachments DROP COLUMN uploaded_by;
ALTER TABLE runs DROP COLUMN started_by;

-- A memory remembers who was in the conversation it came from. The members were never counted
-- when it is recalled; they no longer exist to be named.
UPDATE memories
SET origin_participants = ARRAY(
    SELECT p FROM unnest(origin_participants) AS p WHERE p NOT LIKE 'member:%')
WHERE EXISTS (SELECT 1 FROM unnest(origin_participants) AS p WHERE p LIKE 'member:%');
