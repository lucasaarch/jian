-- What a model call was for, how much its model could be sent, and what it cost at the vendor's list
-- price when it was made (millionths of a dollar; null where no price was known). The ids are not
-- foreign keys: what was spent is still spent when its thread or agent is gone.
ALTER TABLE token_usage
    ADD COLUMN thread_id text,
    ADD COLUMN agent_id text,
    ADD COLUMN run_id text,
    ADD COLUMN context_limit bigint CHECK (context_limit > 0),
    ADD COLUMN cost_microusd bigint CHECK (cost_microusd >= 0);

CREATE INDEX token_usage_thread ON token_usage (thread_id, agent_id, id DESC)
    WHERE thread_id IS NOT NULL;
