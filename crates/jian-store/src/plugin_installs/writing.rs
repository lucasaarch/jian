//! Installing, updating and uninstalling a plugin: the rows and the secrets in one transaction.

use std::collections::BTreeSet;

use sqlx::PgConnection;

use crate::connectors::{ConnectorAccountId, connector_secret_owner};
use crate::secrets::{Sealer, discard_in, store_sealed};
use crate::tokens::random_id;
use crate::{Database, StoreError, TenantCtx};

use super::{
    NewPluginInstall, PluginInstall, PluginInstallId, PluginServerAccount, hex,
    plugin_fields_owner, valid_plugin_name, valid_plugin_skill_name,
};

/// The id of the plugin that runs a plugin's servers, and the kind of its accounts.
const MCP: (&str, &str) = ("mcp", "server");

/// The most skills, and servers, one plugin brings into the home.
const MAX_PARTS: usize = 200;

/// The rules the table cannot say in words: a refusal instead of a failed query.
fn checked(new: &NewPluginInstall) -> Result<(), StoreError> {
    if !valid_plugin_name(&new.name) {
        return Err(StoreError::InvalidWorkspace(
            "a plugin's name is letters, digits, `.`, `_` and `-`, up to 100",
        ));
    }
    if !hex(&new.marketplace_commit, 40)
        || !hex(&new.source_commit, 40)
        || !hex(&new.bundle_hash, 64)
    {
        return Err(StoreError::InvalidWorkspace(
            "a commit is 40 and a hash 64 lowercase hex digits",
        ));
    }
    if new.marketplace_name.trim().is_empty() || new.marketplace_name.chars().count() > 200 {
        return Err(StoreError::InvalidWorkspace(
            "a marketplace's name is 1 to 200 characters",
        ));
    }
    if new.skills.len() > MAX_PARTS || new.servers.len() > MAX_PARTS {
        return Err(StoreError::InvalidWorkspace(
            "a plugin brings at most 200 skills and 200 servers",
        ));
    }
    let mut names = BTreeSet::new();
    for skill in &new.skills {
        if !valid_plugin_skill_name(&skill.name) || !names.insert(skill.name.as_str()) {
            return Err(StoreError::InvalidWorkspace(
                "a plugin's skills have distinct names of lowercase letters, digits, `_` and `-`",
            ));
        }
        if skill.description.trim().is_empty() {
            return Err(StoreError::InvalidWorkspace(
                "a skill has to say when it is used",
            ));
        }
    }
    let mut servers = BTreeSet::new();
    for server in &new.servers {
        let name_ok = !server.account_name.trim().is_empty()
            && server.account_name.chars().count() <= 80
            && !server.account_name.contains('\n');
        if server.server.is_empty() || !servers.insert(server.server.as_str()) || !name_ok {
            return Err(StoreError::InvalidWorkspace(
                "a plugin's servers have distinct names, and accounts of 1 to 80 characters",
            ));
        }
        if !server.config.is_object() {
            return Err(StoreError::InvalidWorkspace(
                "an account's config is a JSON object",
            ));
        }
    }
    Ok(())
}

/// A unique index refusing the plugin's name is a conflict the caller can say.
fn name_taken(action: &'static str) -> impl FnOnce(sqlx::Error) -> StoreError {
    move |source| {
        let unique = source
            .as_database_error()
            .and_then(sqlx::error::DatabaseError::code)
            .is_some_and(|code| code == "23505");
        if unique {
            StoreError::Conflict("a plugin of this name is installed already")
        } else {
            StoreError::query(action)(source)
        }
    }
}

async fn write_skills(
    tx: &mut PgConnection,
    id: &str,
    new: &NewPluginInstall,
) -> Result<(), StoreError> {
    const ACTION: &str = "write a plugin's skills";
    let keep: Vec<&str> = new.skills.iter().map(|s| s.name.as_str()).collect();
    // A skill that is gone takes the agents' choices about it with it (the foreign key).
    sqlx::query("DELETE FROM plugin_skills WHERE install_id = $1 AND NOT (name = ANY($2))")
        .bind(id)
        .bind(&keep)
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
    for skill in &new.skills {
        let files = serde_json::to_value(&skill.files)
            .map_err(|_| StoreError::InvalidWorkspace("a skill's files are text by path"))?;
        // Updated in place, so the agents' choices about a skill that stays are kept.
        sqlx::query(
            "INSERT INTO plugin_skills (install_id, name, description, instructions, files) \
             VALUES ($1, $2, $3, $4, $5) ON CONFLICT (install_id, name) DO UPDATE SET \
             description = EXCLUDED.description, instructions = EXCLUDED.instructions, \
             files = EXCLUDED.files",
        )
        .bind(id)
        .bind(&skill.name)
        .bind(&skill.description)
        .bind(&skill.instructions)
        .bind(files)
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
    }
    Ok(())
}

/// Writes the account's secret, or removes it when the server has none.
async fn write_secret(
    tx: &mut PgConnection,
    sealer: Option<&Sealer>,
    account: &ConnectorAccountId,
    server: &PluginServerAccount,
) -> Result<(), StoreError> {
    for (owner, secret) in [
        (connector_secret_owner(account), &server.secret),
        (plugin_fields_owner(account), &server.fields),
    ] {
        match (secret, sealer) {
            (Some(secret), Some(sealer)) => {
                store_sealed(tx, &owner, &sealer.seal(&owner, secret)?).await?;
            }
            (Some(_), None) => return Err(StoreError::Vanished),
            (None, _) => discard_in(tx, &owner).await?,
        }
    }
    Ok(())
}

/// Discards both secrets of a server's account.
async fn discard_server(tx: &mut PgConnection, account: &str) -> Result<(), StoreError> {
    let account = ConnectorAccountId::new(account);
    discard_in(tx, &connector_secret_owner(&account)).await?;
    discard_in(tx, &plugin_fields_owner(&account)).await
}

async fn write_servers(
    tx: &mut PgConnection,
    sealer: Option<&Sealer>,
    id: &str,
    new: &NewPluginInstall,
) -> Result<(), StoreError> {
    const ACTION: &str = "write a plugin's servers";
    let existing: Vec<(String, String)> = sqlx::query_as(
        "SELECT id, plugin_server FROM connector_accounts WHERE plugin_install_id = $1 FOR UPDATE",
    )
    .bind(id)
    .fetch_all(&mut *tx)
    .await
    .map_err(StoreError::query(ACTION))?;
    for (account, server) in &existing {
        if new.servers.iter().all(|s| &s.server != server) {
            // Its choices and agent links go with the row; its secret is discarded here.
            sqlx::query("DELETE FROM connector_accounts WHERE id = $1")
                .bind(account)
                .execute(&mut *tx)
                .await
                .map_err(StoreError::query(ACTION))?;
            discard_server(tx, account).await?;
        }
    }
    for server in &new.servers {
        let found = existing.iter().find(|(_, name)| *name == server.server);
        let account = if let Some((account, _)) = found {
            // In place: the agents' choices about this account stay.
            sqlx::query(
                "UPDATE connector_accounts SET name = $2, config = $3::text::jsonb, \
                 updated_at = now() WHERE id = $1",
            )
            .bind(account)
            .bind(&server.account_name)
            .bind(server.config.to_string())
            .execute(&mut *tx)
            .await
            .map_err(StoreError::query(ACTION))?;
            ConnectorAccountId::new(account)
        } else {
            let account = ConnectorAccountId::new(random_id("cna_")?);
            sqlx::query(
                "INSERT INTO connector_accounts \
                 (id, plugin, kind, name, scope, config, plugin_install_id, plugin_server) \
                 VALUES ($1, $2, $3, $4, 'shared', $5::text::jsonb, $6, $7)",
            )
            .bind(account.as_str())
            .bind(MCP.0)
            .bind(MCP.1)
            .bind(&server.account_name)
            .bind(server.config.to_string())
            .bind(id)
            .bind(&server.server)
            .execute(&mut *tx)
            .await
            .map_err(StoreError::query(ACTION))?;
            account
        };
        write_secret(tx, sealer, &account, server).await?;
    }
    Ok(())
}

impl Database {
    async fn sealer_for(
        &self,
        ctx: &TenantCtx,
        new: &NewPluginInstall,
    ) -> Result<Option<Sealer>, StoreError> {
        if new
            .servers
            .iter()
            .any(|s| s.secret.is_some() || s.fields.is_some())
        {
            Ok(Some(self.vault().sealer(ctx).await?))
        } else {
            Ok(None)
        }
    }

    /// Installs a plugin: the install, its skills, its servers' accounts (shared, so every agent
    /// reaches them) and their secrets, all or nothing.
    ///
    /// # Errors
    ///
    /// [`StoreError::InvalidWorkspace`] for a value out of bounds, [`StoreError::Conflict`] when a
    /// plugin of that name is installed already.
    pub async fn install_plugin(
        &self,
        ctx: &TenantCtx,
        new: &NewPluginInstall,
    ) -> Result<PluginInstall, StoreError> {
        const ACTION: &str = "install a plugin";
        checked(new)?;
        let sealer = self.sealer_for(ctx, new).await?;
        let id = PluginInstallId::new(random_id("pin_")?);
        let mut tx = self.begin(ctx).await?;
        sqlx::query(
            "INSERT INTO plugin_installs (id, name, marketplace_id, marketplace_name, \
             marketplace_repo, marketplace_ref, marketplace_commit, source_repo, source_commit, \
             bundle_hash, bundle, machine_package) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)",
        )
        .bind(id.as_str())
        .bind(&new.name)
        .bind(new.marketplace.as_ref().map(|m| m.as_str().to_owned()))
        .bind(&new.marketplace_name)
        .bind(&new.marketplace_repo)
        .bind(&new.marketplace_ref)
        .bind(&new.marketplace_commit)
        .bind(&new.source_repo)
        .bind(&new.source_commit)
        .bind(&new.bundle_hash)
        .bind(&new.bundle)
        .bind(&new.machine_package)
        .execute(&mut *tx)
        .await
        .map_err(name_taken(ACTION))?;
        write_skills(&mut tx, id.as_str(), new).await?;
        write_servers(&mut tx, sealer.as_ref(), id.as_str(), new).await?;
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        self.plugin_install(ctx, &id)
            .await?
            .ok_or(StoreError::Vanished)
    }

    /// Updates an installed plugin to `new`, all or nothing. Skills and server accounts that
    /// stay (by name) are changed in place, so the agents' choices about them are kept; those
    /// that are gone are removed with their choices and secrets; new ones are added, on for
    /// every agent. `None` when there is no such install.
    ///
    /// # Errors
    ///
    /// As [`install_plugin`](Self::install_plugin).
    pub async fn update_plugin(
        &self,
        ctx: &TenantCtx,
        id: &PluginInstallId,
        new: &NewPluginInstall,
    ) -> Result<Option<PluginInstall>, StoreError> {
        const ACTION: &str = "update a plugin";
        checked(new)?;
        let sealer = self.sealer_for(ctx, new).await?;
        let mut tx = self.begin(ctx).await?;
        let updated = sqlx::query(
            "UPDATE plugin_installs SET name = $2, marketplace_id = $3, marketplace_name = $4, \
             marketplace_repo = $5, marketplace_ref = $6, marketplace_commit = $7, \
             source_repo = $8, source_commit = $9, bundle_hash = $10, bundle = $11, \
             machine_package = $12, updated_at = now() WHERE id = $1",
        )
        .bind(id.as_str())
        .bind(&new.name)
        .bind(new.marketplace.as_ref().map(|m| m.as_str().to_owned()))
        .bind(&new.marketplace_name)
        .bind(&new.marketplace_repo)
        .bind(&new.marketplace_ref)
        .bind(&new.marketplace_commit)
        .bind(&new.source_repo)
        .bind(&new.source_commit)
        .bind(&new.bundle_hash)
        .bind(&new.bundle)
        .bind(&new.machine_package)
        .execute(&mut *tx)
        .await
        .map_err(name_taken(ACTION))?
        .rows_affected();
        if updated == 0 {
            return Ok(None);
        }
        write_skills(&mut tx, id.as_str(), new).await?;
        write_servers(&mut tx, sealer.as_ref(), id.as_str(), new).await?;
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        self.plugin_install(ctx, id).await
    }

    /// Uninstalls a plugin: its skills, the agents' choices, its servers' accounts and their
    /// secrets, in one transaction. `false` when there is no such install.
    pub async fn uninstall_plugin(
        &self,
        ctx: &TenantCtx,
        id: &PluginInstallId,
    ) -> Result<bool, StoreError> {
        const ACTION: &str = "uninstall a plugin";
        let mut tx = self.begin(ctx).await?;
        let accounts: Vec<String> = sqlx::query_scalar(
            "SELECT id FROM connector_accounts WHERE plugin_install_id = $1 FOR UPDATE",
        )
        .bind(id.as_str())
        .fetch_all(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        let removed = sqlx::query("DELETE FROM plugin_installs WHERE id = $1")
            .bind(id.as_str())
            .execute(&mut *tx)
            .await
            .map_err(StoreError::query(ACTION))?
            .rows_affected();
        for account in &accounts {
            discard_server(&mut tx, account).await?;
        }
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        Ok(removed == 1)
    }
}
