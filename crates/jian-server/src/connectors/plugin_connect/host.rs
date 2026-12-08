//! What a plugin gets while it connects: the tenant's store and the relay, bound to one tenant,
//! one plugin and one attempt's reference.

use std::sync::Mutex;

use futures_util::future::BoxFuture;
use jian_plugin_api::{
    AccountId, AppleMailEndpoint, ConnectHost, HostError, HttpRequest, HttpResponse, NewAccount,
    PendingConnect, RelayCall,
};
use jian_store::{
    ConnectorAccount, ConnectorAccountId, ConnectorScope, Database, NewConnectorAccount,
    NewPendingConnect, TenantCtx,
};
use serde_json::Value;

use crate::connectors::plugin_host::send;
use crate::connectors::plugin_tools::scoped;

/// What a plugin gets while it connects, bound to one tenant, one plugin and one reference.
pub(crate) struct ServerConnect<'a> {
    pub(super) db: &'a Database,
    pub(super) ctx: &'a TenantCtx,
    pub(super) plugin: &'a str,
    pub(super) kinds: &'static [&'static str],
    pub(super) unique_names: bool,
    pub(super) account_ref: &'a str,
    /// Who the account made is for: set at start, kept with the attempt, applied at finish.
    pub(super) scope: ConnectorScope,
    pub(super) http: &'a reqwest::Client,
    pub(super) allow_internal: bool,
    pub(super) relay: &'a crate::RelayClient,
    /// What `finish` took from the store, for the plugin to recall once.
    pub(super) taken: Mutex<Option<jian_store::PendingConnect>>,
}

fn failed(error: impl std::fmt::Display) -> HostError {
    HostError::Failed(error.to_string())
}

impl ConnectHost for ServerConnect<'_> {
    fn create_account(
        &self,
        new: NewAccount,
    ) -> BoxFuture<'_, Result<jian_plugin_api::AccountRef, HostError>> {
        Box::pin(async move {
            if !self.kinds.contains(&new.kind.as_str()) {
                return Err(HostError::Refused(
                    "the plugin does not have accounts of that kind".to_owned(),
                ));
            }
            let secret = new
                .secret
                .as_ref()
                .map(|s| jian_store::secrets::Secret::new(s.expose()));
            let account = self
                .db
                .create_connector_account(
                    self.ctx,
                    &NewConnectorAccount {
                        unique_name: self.unique_names,
                        plugin: self.plugin.to_owned(),
                        kind: new.kind,
                        name: new.name,
                        scope: self.scope.clone(),
                        config: new.config,
                    },
                    secret.as_ref(),
                )
                .await
                .map_err(|error| match error {
                    jian_store::StoreError::InvalidWorkspace(why) => {
                        HostError::Refused(why.to_owned())
                    }
                    // Creating an account conflicts only on its name.
                    jian_store::StoreError::Conflict(_) => HostError::NameTaken,
                    other => failed(other),
                })?;
            Ok(scoped(&account).account)
        })
    }

    fn remember(&self, pending: PendingConnect) -> BoxFuture<'_, Result<(), HostError>> {
        Box::pin(async move {
            // A plugin keeps only the attempt it was asked about, never another's.
            if pending.account_ref != self.account_ref {
                return Err(HostError::Refused(
                    "a pending connect is kept under the reference it was started with".to_owned(),
                ));
            }
            self.db
                .put_pending_connect(
                    self.ctx,
                    &NewPendingConnect {
                        plugin: self.plugin.to_owned(),
                        account_ref: pending.account_ref,
                        verifier: pending
                            .verifier
                            .as_ref()
                            .map(|v| jian_store::secrets::Secret::new(v.expose())),
                        return_to: pending.return_to,
                        data: pending.data,
                        agents: match &self.scope {
                            ConnectorScope::Shared => None,
                            ConnectorScope::Agents(list) => {
                                Some(list.iter().map(|a| a.as_str().to_owned()).collect())
                            }
                        },
                    },
                )
                .await
                .map_err(|_| failed("the pending connect could not be kept"))
        })
    }

    fn recall<'a>(
        &'a self,
        account_ref: &'a str,
    ) -> BoxFuture<'a, Result<Option<PendingConnect>, HostError>> {
        Box::pin(async move {
            if account_ref != self.account_ref {
                return Ok(None);
            }
            let taken = self.taken.lock().map_err(|_| failed("poisoned"))?.take();
            Ok(taken.map(|p| PendingConnect {
                account_ref: p.account_ref,
                verifier: p
                    .verifier
                    .as_ref()
                    .map(|v| jian_plugin_api::Secret::new(v.expose())),
                return_to: p.return_to,
                data: p.data,
            }))
        })
    }

    fn http(&self, request: HttpRequest) -> BoxFuture<'_, Result<HttpResponse, HostError>> {
        Box::pin(async move { send(self.http, request, self.allow_internal).await })
    }

    fn apple_mail_stream(
        &self,
        endpoint: AppleMailEndpoint,
    ) -> BoxFuture<'_, Result<tokio::io::DuplexStream, HostError>> {
        Box::pin(crate::connectors::apple_mail::open_stream(endpoint))
    }

    fn account<'a>(
        &'a self,
        id: &'a AccountId,
    ) -> BoxFuture<'a, Result<Option<jian_plugin_api::AccountRef>, HostError>> {
        Box::pin(async move { Ok(self.own_account(id).await?.map(|a| scoped(&a).account)) })
    }

    fn replace_secret<'a>(
        &'a self,
        id: &'a AccountId,
        secret: jian_plugin_api::Secret,
    ) -> BoxFuture<'a, Result<(), HostError>> {
        Box::pin(async move {
            let account = self.own_account(id).await?.ok_or_else(|| {
                HostError::Refused("there is no such account to sign in to".to_owned())
            })?;
            self.db
                .replace_connector_secret(
                    self.ctx,
                    &account.id,
                    &jian_store::secrets::Secret::new(secret.expose()),
                )
                .await
                .map_err(failed)?;
            Ok(())
        })
    }

    fn relay(&self, call: RelayCall) -> BoxFuture<'_, Result<Value, HostError>> {
        Box::pin(self.relay.plugin_call(self.plugin, self.ctx.id(), call))
    }
}

impl ServerConnect<'_> {
    /// The tenant's account `id`, when it is the plugin's own.
    async fn own_account(&self, id: &AccountId) -> Result<Option<ConnectorAccount>, HostError> {
        Ok(self
            .db
            .connector_account(self.ctx, &ConnectorAccountId::new(id.as_str()))
            .await
            .map_err(failed)?
            .filter(|account| account.plugin == self.plugin))
    }
}
