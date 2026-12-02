-- Some jobs carry a request as it was received (a webhook delivery). Its body has no business in
-- the table once the job is over, but the row has to stay: its idempotency key is what makes a
-- redelivery count once. `scrub` names the payload keys the queue removes when the job becomes
-- `done` or `dead`; a job that names none keeps its payload as before.
ALTER TABLE jobs ADD COLUMN scrub text[] NOT NULL DEFAULT '{}';
