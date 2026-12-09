//! Data for plugin-owned pages in the desktop app.

use std::time::{Duration, Instant};

use futures_util::{StreamExt, stream};
use jian_plugin_api::AccountContext;
use jian_store::{ConnectorAccountState, Database, StoreError, TenantCtx};
use serde_json::{Value, json};

use super::{HTTP_TIMEOUT, Plugins, scoped};

impl Plugins {
    /// Calls a plugin page for each active account and gives it the connected user's identity,
    /// when one of those accounts identifies a personal GitHub installation. Also reports the
    /// time spent finding accounts so the HTTP response can distinguish that from provider I/O.
    pub(crate) async fn page_data(
        &self,
        db: &Database,
        ctx: &TenantCtx,
        plugin_id: &str,
        page: &str,
        mut query: Value,
    ) -> Result<(Value, Duration), StoreError> {
        let Some(plugin) = self.plugin(plugin_id) else {
            return Ok((json!({ "identity": null, "accounts": [] }), Duration::ZERO));
        };
        let started = Instant::now();
        let accounts = db.plugin_connector_accounts(ctx, plugin_id).await?;
        let lookup = started.elapsed();
        let identity = accounts
            .iter()
            .filter(|account| account.state == ConnectorAccountState::Active)
            .find_map(|account| plugin.page_identity(&scoped(account).account));
        if let Some(identity) = &identity {
            query["identity"] = json!(identity);
        }

        // Independent installations can answer concurrently. Bound the work and keep account
        // order stable so duplicate entries resolve to the same account on every refresh.
        let active = accounts
            .into_iter()
            .filter(|account| account.state == ConnectorAccountState::Active);
        let query = &query;
        let results = stream::iter(active).map(|account| async move {
            let reference = scoped(&account).account;
            let host = self.host(db, ctx, plugin, &reference.id);
            let context = AccountContext::new(&host, &reference, plugin.permissions());
            let answer =
                tokio::time::timeout(HTTP_TIMEOUT, plugin.page_data(&context, page, query))
                    .await
                    .unwrap_or_else(|_| {
                        Err(jian_plugin_api::ToolError::new("the service timed out"))
                    });
            match answer {
                Ok(data) => {
                    json!({ "id": account.id.to_string(), "name": account.name, "data": data })
                }
                Err(error) => {
                    json!({ "id": account.id.to_string(), "name": account.name, "error": error.0 })
                }
            }
        }).buffered(4).collect::<Vec<_>>().await;

        Ok((json!({ "identity": identity, "accounts": results }), lookup))
    }
}
