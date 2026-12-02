-- A delivery finds the accounts it is for by the account's `externalId` (every plugin alike). A
-- Linear account kept its workspace under `organizationId`; it is renamed, and the address of a
-- webhook the account used to show (the relay delivers now) is dropped.
UPDATE connector_accounts
SET config = (config - 'organizationId' - 'webhookUrl')
    || jsonb_build_object('externalId', config -> 'organizationId')
WHERE plugin = 'linear' AND config ? 'organizationId';

UPDATE connector_accounts
SET config = config - 'webhookUrl'
WHERE plugin = 'linear' AND config ? 'webhookUrl';
