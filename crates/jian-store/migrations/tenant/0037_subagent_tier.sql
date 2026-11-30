-- How much model a subagent's work was said to need. `deep` is the agent's own model, which is what
-- every subagent made before this had.
ALTER TABLE subagents
    ADD COLUMN tier text NOT NULL DEFAULT 'deep' CHECK (tier IN ('light', 'standard', 'deep'));
