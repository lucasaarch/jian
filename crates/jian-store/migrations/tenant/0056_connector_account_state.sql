-- Whether a connector account works, as its service last said through the relay: an owner can
-- suspend a GitHub App installation and lift it again, and the account must keep its settings and
-- agents meanwhile, so a suspension is a state of the row and not a deletion. A suspended account
-- gives no tools and takes no events. Every existing account was working when this ran.
ALTER TABLE connector_accounts
    ADD COLUMN state text NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'suspended'));
