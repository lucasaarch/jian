-- A file someone attached to a message. The bytes are in the blob store under `storage_key`, as a
-- project's files are. Until the message is sent it is in none, and whoever sent it may take it
-- back; one left in none for a day is swept. `kind` is what the gateway found the bytes to be, and
-- never what the sender said they were.
CREATE TABLE attachments (
    id text PRIMARY KEY,
    seq bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
    thread_id text NOT NULL REFERENCES threads (id) ON DELETE CASCADE,
    message_id text REFERENCES messages (id) ON DELETE CASCADE,
    name text NOT NULL CHECK (btrim(name) <> ''),
    size_bytes bigint NOT NULL CHECK (size_bytes >= 0),
    mime text NOT NULL,
    kind text NOT NULL CHECK (kind IN ('image', 'text', 'other')),
    sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
    uploaded_by text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    storage_key text NOT NULL UNIQUE
);
CREATE INDEX attachments_thread ON attachments (thread_id, seq);
CREATE INDEX attachments_message ON attachments (message_id);
CREATE INDEX attachments_unsent ON attachments (created_at) WHERE message_id IS NULL;
