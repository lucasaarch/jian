-- Preserve the current instructions as editable memories. Each chunk fits the
-- 4,000 UTF-16 unit editor even when every character is a surrogate pair.
WITH parts AS (
 SELECT id AS profile_id, updated_at, n,
        substring(instructions FROM n FOR 2000) AS content
 FROM profiles CROSS JOIN LATERAL generate_series(1, length(instructions), 2000) AS n
), inserted AS (
 INSERT INTO memories(profile_id,key,title,kind,content,version,created_at,updated_at)
 SELECT profile_id, 'agent-instructions-' || n || '-' || gen_random_uuid(),
        'Agent instructions' || CASE WHEN n=1 THEN '' ELSE ' (continued)' END,
        'preference',content,1,updated_at,updated_at
 FROM parts WHERE btrim(content) <> ''
 RETURNING *
), snapshots AS (
 INSERT INTO memory_revisions(profile_id,key,version,title,kind,content,importance,aliases,updated_at)
 SELECT profile_id,key,version,title,kind,content,importance,aliases,updated_at FROM inserted
 RETURNING profile_id,key,version,updated_at
)
INSERT INTO memory_evidence(profile_id,key,version,origin,created_at)
SELECT profile_id,key,version,'legacy',updated_at FROM snapshots;
--> statement-breakpoint
ALTER TABLE profiles DROP COLUMN instructions;
--> statement-breakpoint
INSERT INTO agent_defaults(profile_id,overrides)
SELECT profile_id,jsonb_build_object('learning',model)
FROM learning_settings WHERE model IS NOT NULL AND model <> 'null'::jsonb
ON CONFLICT(profile_id) DO UPDATE SET overrides=agent_defaults.overrides || excluded.overrides;
--> statement-breakpoint
UPDATE learning_settings SET next_review=least(next_review,now()) WHERE daily_tokens IS NOT NULL;
--> statement-breakpoint
ALTER TABLE learning_settings DROP COLUMN daily_tokens, DROP COLUMN model;
