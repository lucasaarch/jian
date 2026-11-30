-- A vendor has one active account, whatever its mode: the owner answers through a key or through
-- a subscription, and chooses which. Where both were active the subscription stays, so that
-- nobody starts paying per token. The key is kept, inactive, to be turned on again.
UPDATE provider_accounts AS key
   SET active = false
 WHERE key.mode = 'api' AND key.active
   AND EXISTS (SELECT 1 FROM provider_accounts AS plan
                WHERE plan.provider = key.provider
                  AND plan.mode = 'subscription' AND plan.active);

DROP INDEX provider_accounts_one_active;
CREATE UNIQUE INDEX provider_accounts_one_active ON provider_accounts (provider) WHERE active;
