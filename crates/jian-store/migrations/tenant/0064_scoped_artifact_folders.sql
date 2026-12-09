-- Agent-created folders follow the same conversation and project boundary as artifacts.
ALTER TABLE artifact_folders
    ADD COLUMN thread_id text,
    ADD COLUMN project_id text;

CREATE INDEX artifact_folders_thread ON artifact_folders (thread_id)
    WHERE thread_id IS NOT NULL;
CREATE INDEX artifact_folders_project ON artifact_folders (project_id)
    WHERE project_id IS NOT NULL;
