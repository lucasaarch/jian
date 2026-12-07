-- The name at creation stays with a skill even if the agent is renamed or archived.
ALTER TABLE skills ADD COLUMN created_by text;
