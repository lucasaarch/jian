-- A session opens a home as its owner and belongs to no account: the gateway stops knowing
-- people, who live in the control plane. Its `subject_id` is `owner`, like the owner token's.
-- Only the shape check changes here; `account_id` and the account tables are dropped later.
ALTER TABLE api_tokens DROP CONSTRAINT api_tokens_session_shape;
ALTER TABLE api_tokens
    ADD CONSTRAINT api_tokens_session_shape
    CHECK (kind <> 'session' OR expires_at IS NOT NULL);
