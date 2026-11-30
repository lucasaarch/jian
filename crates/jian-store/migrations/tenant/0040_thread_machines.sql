-- Where an agent works in a conversation: the gateway's own machine or a connected one. It was the
-- agent's, for all of its conversations; one bot may work on the gateway in one and on somebody's
-- computer in another. No row is the deploy's default.
-- machine_id has no foreign key on purpose: a machine that is removed leaves the choice behind,
-- and a run that meets it says the machine is gone instead of silently going elsewhere.
CREATE TABLE thread_machines (
    thread_id text NOT NULL REFERENCES threads (id) ON DELETE CASCADE,
    agent_id text NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
    -- Null: the gateway's own.
    machine_id text,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (thread_id, agent_id)
);

ALTER TABLE agent_config
    DROP CONSTRAINT agent_config_machine_shape,
    DROP COLUMN machine_kind,
    DROP COLUMN machine_id,
    -- A conversation is summarized by how full its model is, and not at a size somebody chose.
    DROP COLUMN compact_at;
