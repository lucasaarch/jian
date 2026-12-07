-- Skill authorship records an agent's display name, independent of user accounts.
ALTER TABLE skills RENAME COLUMN created_by TO creator_agent_name;
