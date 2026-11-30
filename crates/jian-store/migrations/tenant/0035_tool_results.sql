-- What a tool returned, whole, when it was too long for the model to be given: the model is given
-- its start and its end, and reads the rest from here. It belongs to the thread, and only runs of
-- that thread read it. Kept for some days and for the newest results of a thread
-- (`jian_store::tool_results`), so what is asked for here may be gone.
CREATE TABLE tool_results (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    thread_id text NOT NULL REFERENCES threads (id) ON DELETE CASCADE,
    tool text NOT NULL,
    content text NOT NULL CHECK (octet_length(content) <= 1048576),
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX tool_results_thread ON tool_results (thread_id, id DESC);
CREATE INDEX tool_results_age ON tool_results (created_at);
