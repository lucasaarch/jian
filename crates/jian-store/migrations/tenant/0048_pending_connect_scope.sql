-- Who the account a connect makes is for, chosen when the person starts: the ids of the agents,
-- or NULL for every agent of the workspace. It is applied when the account is created, so an
-- account for some agents is never, even for a moment, shared with all.
ALTER TABLE pending_connects ADD COLUMN agents text[];
