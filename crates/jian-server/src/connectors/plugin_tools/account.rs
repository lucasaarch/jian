//! One account outside a run: the check a screen asks for, the tools a person picks from, an item
//! and an action.
//!
//! A suspended account does none of it: its service said it may not be used. The one way back
//! that does not wait on the relay is [`Plugins::probe`], which asks the service again
//! ([`Plugin::recheck`]) and marks the account active when it agrees. The relay's own word that a
//! suspension was lifted (`resumed`) is a frame it does not send again, so without this an account
//! whose frame was lost would stay suspended for good.

use std::sync::{Arc, Mutex};

use jian_plugin_api::{
    AccountContext, AccountRef, ActionOutcome, ActionRequest, AgentEvent, ItemInfo, ItemRef,
    Plugin, ToolError,
};
use jian_store::{ConnectorAccount, ConnectorAccountState, Database, TenantCtx};

use super::{PREPARE_TIMEOUT, Plugins, scoped};

/// What a suspended account answers to anything but [`Plugins::probe`].
const SUSPENDED: &str =
    "the service suspended this account; it cannot be used until the suspension is lifted";

/// Refuses an account its service suspended.
fn active(account: &ConnectorAccount) -> Result<(), String> {
    match account.state {
        ConnectorAccountState::Active => Ok(()),
        ConnectorAccountState::Suspended => Err(SUSPENDED.to_owned()),
    }
}

impl Plugins {
    /// Tries one account the way a run would, and says why it does not work: the check made when
    /// an account is added, so a wrong address or key is told to the person who typed it.
    ///
    /// A suspended account is asked about anew instead ([`Plugin::recheck`]); when its service
    /// takes it again it is marked active, and when not it stays suspended. Its tools are still
    /// not given by an `account` read before this call: that value says suspended.
    ///
    /// # Errors
    ///
    /// A sentence for a person, with no secret in it.
    pub async fn probe(
        &self,
        db: &Database,
        ctx: &TenantCtx,
        account: &ConnectorAccount,
    ) -> Result<(), String> {
        let reference = scoped(account).account;
        let plugin = self.plugin_of(&reference)?;
        if account.state == ConnectorAccountState::Active {
            return self.prepare_one(db, ctx, plugin, &reference).await;
        }
        let host = self.host(db, ctx, plugin, &reference.id);
        let context = AccountContext::new(&host, &reference, plugin.permissions());
        tokio::time::timeout(PREPARE_TIMEOUT, plugin.recheck(&context))
            .await
            .unwrap_or_else(|_| Err("the service did not answer in time".to_owned()))
            .map_err(|why| format!("{SUSPENDED}: {why}"))?;
        db.set_connector_account_state(ctx, &account.id, ConnectorAccountState::Active)
            .await
            .map_err(|error| {
                tracing::warn!(%error, plugin = plugin.id(), "could not mark a lifted account active");
                "the account could not be marked active again".to_owned()
            })?;
        tracing::info!(
            plugin = plugin.id(),
            "a suspended account's service takes it again"
        );
        Ok(())
    }

    /// The tools `account` offers, by the plugin's own names with what the model reads of each:
    /// what a person picks from when choosing the ones an agent gets. Empty for an account whose
    /// plugin is not in this build, whose list has not been read ([`probe`](Self::probe) reads
    /// it) or that is suspended.
    #[must_use]
    pub fn account_tools(&self, account: &ConnectorAccount) -> Vec<(String, String)> {
        if active(account).is_err() {
            return Vec::new();
        }
        let account = scoped(account).account;
        self.registry
            .get(&account.plugin)
            .map(|plugin| {
                plugin
                    .tools(&account)
                    .into_iter()
                    .map(|def| (def.name.to_owned(), def.description))
                    .collect()
            })
            .unwrap_or_default()
    }

    /// What an item is called, from the plugin of `account`: the check made before a thread is
    /// started about it.
    ///
    /// # Errors
    ///
    /// A sentence for a person, with no secret in it; a suspended account is refused.
    pub(crate) async fn item(
        &self,
        db: &Database,
        ctx: &TenantCtx,
        account: &ConnectorAccount,
        request: ItemRef,
    ) -> Result<ItemInfo, String> {
        active(account)?;
        let account = scoped(account).account;
        let plugin = self.plugin_of(&account)?;
        let host = self.host(db, ctx, plugin, &account.id);
        let context = AccountContext::new(&host, &account, plugin.permissions());
        tokio::time::timeout(PREPARE_TIMEOUT, plugin.item(&context, request))
            .await
            .unwrap_or_else(|_| Err(ToolError::new("the service did not answer in time")))
            .map_err(|error| error.0)
    }

    /// Runs an action of the plugin of `account` (send something about an item to an agent).
    ///
    /// # Errors
    ///
    /// A sentence for a person, with no secret in it; a suspended account is refused.
    pub(crate) async fn run_action(
        &self,
        db: &Database,
        ctx: &TenantCtx,
        account: &ConnectorAccount,
        request: ActionRequest,
        held: Option<&Mutex<Vec<AgentEvent>>>,
    ) -> Result<ActionOutcome, String> {
        active(account)?;
        let account = scoped(account).account;
        let plugin = self.plugin_of(&account)?;
        let mut host = self.host(db, ctx, plugin, &account.id);
        host.held = held;
        let context = AccountContext::new(&host, &account, plugin.permissions());
        tokio::time::timeout(PREPARE_TIMEOUT, plugin.run_action(&context, request))
            .await
            .unwrap_or_else(|_| Err(ToolError::new("the service did not answer in time")))
            .map_err(|error| error.0)
    }

    fn plugin_of(&self, account: &AccountRef) -> Result<&Arc<dyn Plugin>, String> {
        self.registry
            .get(&account.plugin)
            .filter(|plugin| plugin.kinds().contains(&account.kind.as_str()))
            .ok_or_else(|| "no plugin of this build runs this kind of account".to_owned())
    }
}
