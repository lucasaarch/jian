-- All library skills belong to the workspace. Only explicit exclusions are kept for each agent.
CREATE TABLE agent_library_skills_off (
    agent_id text NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
    skill_id text NOT NULL REFERENCES skills (id) ON DELETE CASCADE,
    PRIMARY KEY (agent_id, skill_id)
);
