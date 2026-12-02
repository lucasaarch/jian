-- A skill's source is generic: `user`, or a `git` repository (any host) with a path and a ref.
-- `source_ref` held the git ref as text; it becomes the jsonb of the whole source, so the old
-- column is set aside first.

ALTER TABLE skills RENAME COLUMN source_ref TO legacy_ref;
ALTER TABLE skills ADD COLUMN source_kind text;
ALTER TABLE skills ADD COLUMN source_ref jsonb;

UPDATE skills SET
    source_kind = 'git',
    source_ref = jsonb_build_object(
        'url', 'https://github.com/' || source_repo,
        'path', source_path,
        'reference', legacy_ref)
WHERE origin = 'github';
UPDATE skills SET source_kind = 'user' WHERE origin = 'user';

ALTER TABLE skills ALTER COLUMN source_kind SET NOT NULL;
ALTER TABLE skills DROP COLUMN origin, DROP COLUMN source_repo, DROP COLUMN source_path,
    DROP COLUMN legacy_ref;
ALTER TABLE skills ADD CONSTRAINT skills_source_check CHECK (
    (source_kind = 'user' AND source_ref IS NULL)
    OR (source_kind = 'git' AND source_ref ? 'url' AND source_ref ? 'path'
        AND source_ref ? 'reference'));
