//! The import of the old Jian's provider accounts.

use crate::legacy::ImportOutcome;
use crate::{Database, StoreError, TenantCtx};
use jian_core::{AccountMode, ProviderKind};

use super::{MAX_LABEL_CHARS, clean_label};

/// A row of the old `providers` that is not revoked, as the import engine reads it.
#[derive(Clone, Debug)]
pub struct LegacyProvider {
    /// The old uuid, kept as the account's id: it is also the name of the key's secret.
    pub id: String,
    /// The old `name`.
    pub name: String,
    /// The old `label`, which the owner typed and `name` does not always carry.
    pub label: Option<String>,
    /// The old `kind`.
    pub kind: String,
    /// Whether the old row signed in with a provider's own flow (the old `auth_mode`), which
    /// `jian_llm::is_legacy_sign_in_mode` reads, rather than with a key.
    pub sign_in: bool,
    /// The old `credential`: `subscription` for a token.
    pub credential: Option<String>,
    /// The old `base_url`.
    pub base_url: Option<String>,
    /// The old `active`.
    pub active: bool,
    /// `created_at`.
    pub created_at: String,
}

/// An account ready to insert, checked.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProviderImport {
    id: String,
    provider: ProviderKind,
    mode: AccountMode,
    label: String,
    base_url: Option<String>,
    active: bool,
    created_at: String,
}

impl ProviderImport {
    /// The account's id, and the vault owner of its key is [`provider_secret_owner`](super::provider_secret_owner) of it.
    pub fn id(&self) -> &str {
        &self.id
    }

    /// How it signs in.
    pub fn mode(&self) -> AccountMode {
        self.mode
    }

    /// The vendor.
    pub fn provider(&self) -> ProviderKind {
        self.provider
    }
}

impl LegacyProvider {
    /// Checks the row and maps it to the new shape. Fails on a missing id or an unknown vendor;
    /// repairs the label.
    pub fn into_import(self) -> Result<ProviderImport, StoreError> {
        let id = self.id.trim().to_owned();
        if id.is_empty() {
            return Err(StoreError::InvalidImport("a row without an id"));
        }
        let provider = ProviderKind::parse(self.kind.trim())
            .ok_or(StoreError::InvalidImport("a provider of an unknown vendor"))?;
        let subscription = self.sign_in || self.credential.as_deref() == Some("subscription");
        let wanted = self.label.as_deref().unwrap_or(&self.name);
        let cleaned: String = wanted.chars().filter(|c| !c.is_control()).collect();
        let label = clean_label(&cleaned.chars().take(MAX_LABEL_CHARS).collect::<String>())
            .unwrap_or_else(|_| provider.to_string());
        Ok(ProviderImport {
            id,
            provider,
            mode: if subscription {
                AccountMode::Subscription
            } else {
                AccountMode::Api
            },
            label,
            base_url: self.base_url.filter(|url| !url.trim().is_empty()),
            active: self.active,
            created_at: self.created_at,
        })
    }
}

impl Database {
    /// Writes an old account, keeping its id. A row whose id is already there is left as it is.
    /// It is active only if its vendor has no active account yet, so a run after the
    /// owner chose another account does not take the choice back.
    pub async fn import_provider(
        &self,
        ctx: &TenantCtx,
        account: &ProviderImport,
    ) -> Result<ImportOutcome, StoreError> {
        const ACTION: &str = "import a provider account";
        let mut tx = self.begin(ctx).await?;
        let inserted = sqlx::query(
            "INSERT INTO provider_accounts (id, provider, mode, label, base_url, active, created_at) \
             SELECT $1, $2, $3, $4, $5, \
                    $6 AND NOT EXISTS (SELECT 1 FROM provider_accounts \
                                       WHERE provider = $2 AND active), \
                    $7::text::timestamptz \
             ON CONFLICT (id) DO NOTHING",
        )
        .bind(&account.id)
        .bind(account.provider.as_str())
        .bind(account.mode.as_str())
        .bind(&account.label)
        .bind(&account.base_url)
        .bind(account.active)
        .bind(&account.created_at)
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?
        .rows_affected();
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        Ok(if inserted == 0 {
            ImportOutcome::AlreadyThere
        } else {
            ImportOutcome::Imported
        })
    }
}
