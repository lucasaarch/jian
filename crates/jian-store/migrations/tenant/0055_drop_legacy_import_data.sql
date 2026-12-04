-- Old message parts have no reader or writer after the Node Jian importer is removed. Preserve
-- every supported part, including its order, before dropping the legacy identifier columns.
UPDATE messages AS message
SET parts = COALESCE(
    (
        SELECT jsonb_agg(element.part ORDER BY element.ordinal)
        FROM jsonb_array_elements(message.parts) WITH ORDINALITY AS element(part, ordinal)
        WHERE element.part ->> 'type' IS DISTINCT FROM 'legacy'
    ),
    '[]'::jsonb
)
WHERE EXISTS (
    SELECT 1
    FROM jsonb_array_elements(message.parts) AS element(part)
    WHERE element.part ->> 'type' = 'legacy'
);

ALTER TABLE agents DROP COLUMN legacy_id;
ALTER TABLE threads DROP COLUMN legacy_id;
ALTER TABLE messages DROP COLUMN legacy_id;
ALTER TABLE memories DROP COLUMN legacy_id;
ALTER TABLE projects DROP COLUMN legacy_id;
ALTER TABLE schedules DROP COLUMN legacy_id;
ALTER TABLE skills DROP COLUMN legacy_id;
ALTER TABLE artifact_folders DROP COLUMN legacy_id;
ALTER TABLE artifacts DROP COLUMN legacy_id;
ALTER TABLE connector_accounts DROP COLUMN legacy_id;
ALTER TABLE channel_accounts DROP COLUMN legacy_id;