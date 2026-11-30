-- How hard an agent's model thinks, by the level's name, and whether it answers faster at the
-- vendor's higher price. No level is the gateway's own choice for the model.
ALTER TABLE agent_config
    ADD COLUMN model_effort text,
    ADD COLUMN model_fast boolean NOT NULL DEFAULT false;
