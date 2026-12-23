ALTER TABLE session_artifacts ADD COLUMN author_name text;
--> statement-breakpoint
UPDATE session_artifacts a SET author_name = p.name FROM profiles p WHERE p.id = a.profile_id;
--> statement-breakpoint
ALTER TABLE session_artifacts DROP CONSTRAINT session_artifacts_profile_id_fkey, ALTER COLUMN profile_id DROP NOT NULL, ADD FOREIGN KEY (profile_id) REFERENCES profiles(id) ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE artifact_folders DROP CONSTRAINT artifact_folders_profile_id_fkey, ALTER COLUMN profile_id DROP NOT NULL, ADD FOREIGN KEY (profile_id) REFERENCES profiles(id) ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE session_artifact_versions ADD COLUMN agent_id uuid;
--> statement-breakpoint
UPDATE session_artifact_versions v SET agent_id = a.profile_id FROM session_artifacts a WHERE a.id = v.artifact_id AND v.author = 'agent';
--> statement-breakpoint
CREATE INDEX session_artifacts_library ON session_artifacts (pinned, updated_at, id);
--> statement-breakpoint
CREATE INDEX session_artifacts_recent ON session_artifacts (updated_at, id);
--> statement-breakpoint
CREATE TABLE artifact_access (
 session_id uuid PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
 artifact_id uuid NOT NULL REFERENCES session_artifacts(id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX artifact_access_target ON artifact_access (artifact_id);
