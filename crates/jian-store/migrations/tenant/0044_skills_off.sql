-- The skills switched off in the workspace, built-in or its own, by name: no agent is offered one,
-- whatever was chosen for it. What was chosen is kept for when it is on again. A name that is no
-- skill's is inert.
CREATE TABLE skills_off (
    name text PRIMARY KEY CHECK (name ~ '^[a-z0-9_-]{1,64}$')
);
