-- The tools an agent loaded in a thread, beyond those every request has. The next run of the
-- thread is shown them where they were loaded, so that what it sends opens as the run before did.
--   seq: the message that holds the call that loaded it. The model is shown the tool from there.
--   ord: its place among the tools of that message.
--   used_seq: the newest message that loaded or called it. One not used between two summaries of
--     the thread is not loaded any more; its row stays until it is loaded again.
CREATE TABLE tool_loads (
    thread_id text NOT NULL REFERENCES threads (id) ON DELETE CASCADE,
    agent_id text NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
    name text NOT NULL CHECK (name <> ''),
    seq bigint NOT NULL CHECK (seq >= 1),
    ord integer NOT NULL CHECK (ord >= 0),
    used_seq bigint NOT NULL,
    PRIMARY KEY (thread_id, agent_id, name)
);
