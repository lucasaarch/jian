-- The size, in tokens, at which an agent's conversations are summarized. No size is the gateway's
-- own choice, near the end of what the model reads; a size past that counts as it. Under 50,000 a
-- conversation would be summarized every few steps, and each summary is paid for.
ALTER TABLE agent_config
    ADD COLUMN compact_at bigint CHECK (compact_at BETWEEN 50000 AND 20000000);
