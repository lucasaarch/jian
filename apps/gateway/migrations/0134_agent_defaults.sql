CREATE TABLE agent_defaults (
  profile_id uuid PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
  overrides jsonb NOT NULL
);
