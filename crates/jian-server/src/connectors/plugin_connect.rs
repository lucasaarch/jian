//! The generic connect routes: `POST /v1/plugins/{plugin}/connect`, `…/connect/finish` and
//! `GET …/connect/{account_ref}`; the browser's way back is `plugin_callback`.
//!
//! Which service is behind them is the plugin's to say ([`Plugin::connect_start`] and
//! [`Plugin::connect_finish`]); the gateway mints the reference, checks where the person returns
//! to (its own callback page when the caller names nothing), keeps what the plugin remembers
//! between the two calls in the tenant's store for
//! [`PENDING_CONNECT_TTL`](jian_store::PENDING_CONNECT_TTL), creates the account the plugin asks
//! for and keeps how the connect ended for as long, for the screen that follows it. Only the
//! home's owner starts, finishes or follows a connect.
//!
//! The reference is `<128 random bits>.<tenant>`: the plugin sends it to the service as the OAuth
//! `state`, so the callback, which has no token, learns from it alone which tenant to look in. The
//! tenant part is no secret and proves nothing; the random part, found in that tenant's store, is
//! what binds the browser to the attempt.
//!
//! A pending connect is taken, not read: a second `finish` for the same reference, an expired one,
//! one for another plugin (which leaves it usable by its own) or another tenant's, is a 404 and
//! creates nothing.

use std::sync::Mutex;

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use futures_util::future::BoxFuture;
use jian_plugin_api::{
    AccountId, ConnectContext, ConnectFinish, ConnectHost, ConnectStart, HostError, HttpRequest,
    HttpResponse, NewAccount, PendingConnect, Plugin, PluginError, RelayCall,
};
use jian_protocol::connectors::{
    ConnectFinishRequest, ConnectStartRequest, ConnectStartedView, ConnectStatusView,
    ConnectorAccountView, ConnectorScopeView,
};
use jian_store::{
    AgentId, ConnectStatus, ConnectorAccount, ConnectorAccountId, ConnectorScope, Database,
    MAX_CONNECTOR_NAME_CHARS, NewConnectorAccount, NewPendingConnect, TenantCtx, TenantId,
};
use serde_json::Value;
use url::Url;

use crate::connectors::accounts::view_of;
use crate::connectors::plugin_host::{send, send_public};
use crate::connectors::plugin_tools::scoped;
use crate::http::auth::Principal;
use crate::http::shared::failure;
use crate::http::{Refusal, not_found, refuse, require_owner, tenant_ctx};
use crate::{AppState, PublicUrl};

/// The most bytes of a `return_to` address.
const MAX_RETURN_TO_BYTES: usize = 2048;

/// What a plugin gets while it connects, bound to one tenant, one plugin and one reference.
pub(crate) struct ServerConnect<'a> {
    db: &'a Database,
    ctx: &'a TenantCtx,
    plugin: &'a str,
    kinds: &'static [&'static str],
    unique_names: bool,
    account_ref: &'a str,
    /// Who the account made is for: set at start, kept with the attempt, applied at finish.
    scope: ConnectorScope,
    http: &'a reqwest::Client,
    allow_internal: bool,
    relay: &'a crate::RelayClient,
    /// What `finish` took from the store, for the plugin to recall once.
    taken: Mutex<Option<jian_store::PendingConnect>>,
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
                    jian_store::StoreError::InvalidWorkspace(why)
                    | jian_store::StoreError::Conflict(why) => HostError::Refused(why.to_owned()),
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

    fn http_public(&self, request: HttpRequest) -> BoxFuture<'_, Result<HttpResponse, HostError>> {
        Box::pin(send_public(request))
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

/// Whether the person may be sent back to `return_to`: an address under the gateway's own public
/// URL (same origin, and a path at or below the public URL's), with no credentials in it.
fn return_to_is_ours(return_to: &str, public_url: Option<&PublicUrl>) -> bool {
    if return_to.len() > MAX_RETURN_TO_BYTES {
        return false;
    }
    let Ok(target) = Url::parse(return_to) else {
        return false;
    };
    if !target.username().is_empty() || target.password().is_some() {
        return false;
    }
    let Some(base) = public_url.and_then(|p| Url::parse(p.home()).ok()) else {
        return false;
    };
    if target.origin() != base.origin() {
        return false;
    }
    let root = base.path().trim_end_matches('/');
    let path = target.path();
    path == root
        || path
            .strip_prefix(root)
            .is_some_and(|rest| rest.starts_with('/'))
}

/// `<128 random bits, base64url>.<tenant>`. Neither part has a `.` of its own.
fn new_account_ref(tenant: &TenantId) -> Result<String, Refusal> {
    let mut bytes = [0_u8; 16];
    getrandom::fill(&mut bytes).map_err(|_| {
        refuse(
            StatusCode::INTERNAL_SERVER_ERROR,
            "internal",
            "internal error",
        )
    })?;
    Ok(format!("{}.{tenant}", URL_SAFE_NO_PAD.encode(bytes)))
}

/// The tenant a reference names, read from it alone; nothing is proven by it.
pub(crate) fn tenant_of(account_ref: &str) -> Option<TenantId> {
    let (_, tenant) = account_ref.rsplit_once('.')?;
    TenantId::parse(tenant).ok()
}

/// Why a connect did not finish: the status and code an API caller gets, and the words a person
/// reads (on the callback page too). Never a secret or a token.
pub(crate) struct Unfinished {
    pub(crate) status: StatusCode,
    pub(crate) code: &'static str,
    pub(crate) message: String,
}

impl Unfinished {
    pub(crate) fn new(status: StatusCode, code: &'static str, message: impl Into<String>) -> Self {
        Self {
            status,
            code,
            message: message.into(),
        }
    }

    fn refusal(&self) -> Refusal {
        refuse(self.status, self.code, &self.message)
    }

    pub(crate) fn internal(error: &impl std::fmt::Display) -> Self {
        tracing::warn!(%error, "a connect could not be finished");
        Self::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            "internal",
            "internal error",
        )
    }
}

/// How a plugin's failure to connect is told: what it refused is the caller's to fix, the rest
/// is not.
fn plugin_failure(error: &PluginError) -> Unfinished {
    match error {
        PluginError::Unsupported => Unfinished::new(
            StatusCode::BAD_REQUEST,
            "unsupported",
            "this plugin cannot be connected this way",
        ),
        PluginError::Host(HostError::Refused(why)) => {
            Unfinished::new(StatusCode::BAD_REQUEST, "refused", why.as_str())
        }
        PluginError::Host(HostError::RelayNotConfigured) => Unfinished::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "not_configured",
            "relay not configured",
        ),
        PluginError::Host(HostError::RelayRefused { message, .. }) => {
            Unfinished::new(StatusCode::BAD_REQUEST, "refused", message.as_str())
        }
        other => {
            tracing::warn!(%other, "a plugin failed to connect an account");
            Unfinished::new(
                StatusCode::BAD_GATEWAY,
                "connect_failed",
                "the plugin could not connect the account",
            )
        }
    }
}

fn plugin_of<'a>(app: &'a AppState, id: &str) -> Result<&'a std::sync::Arc<dyn Plugin>, Refusal> {
    app.plugins.plugin(id).ok_or_else(|| not_found("plugin"))
}

/// `POST /v1/plugins/{plugin}/connect`: mints the reference and lets the plugin start.
pub(crate) async fn start(
    State(app): State<AppState>,
    principal: Principal,
    Path(plugin_id): Path<String>,
    Json(body): Json<ConnectStartRequest>,
) -> Result<Json<ConnectStartedView>, Refusal> {
    require_owner(&principal)?;
    let plugin = plugin_of(&app, &plugin_id)?;
    let name = body.name.trim();
    if name.is_empty() || name.chars().count() > MAX_CONNECTOR_NAME_CHARS {
        return Err(refuse(
            StatusCode::BAD_REQUEST,
            "invalid_input",
            "the account needs a name",
        ));
    }
    let public_url = app.settings.public_url.as_ref();
    let return_to = body
        .return_to
        .or_else(|| public_url.map(PublicUrl::plugin_callback))
        .unwrap_or_default();
    if !return_to_is_ours(&return_to, public_url) {
        let why = if app.settings.public_url.is_none() {
            "this gateway has no public URL; set JIAN_PUBLIC_URL (or --public-url) to connect plugins"
        } else {
            "return_to must be an address of this gateway"
        };
        return Err(refuse(StatusCode::BAD_REQUEST, "invalid_return_to", why));
    }
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let account_ref = new_account_ref(ctx.id())?;
    let (http, allow_internal) = app.plugins.outbound();
    let host = ServerConnect {
        db: &app.db,
        ctx: &ctx,
        plugin: plugin.id(),
        kinds: plugin.kinds(),
        unique_names: plugin.unique_account_names(),
        account_ref: &account_ref,
        scope: match body.scope {
            None | Some(ConnectorScopeView::Shared) => ConnectorScope::Shared,
            Some(ConnectorScopeView::Agents { agents }) => {
                ConnectorScope::Agents(agents.into_iter().map(AgentId::new).collect())
            }
        },
        http,
        allow_internal,
        relay: app.plugins.relay(),
        taken: Mutex::new(None),
    };
    let connect = ConnectContext::new(&host, plugin.permissions());
    let started = plugin
        .connect_start(
            &connect,
            ConnectStart {
                account_ref: account_ref.clone(),
                name: name.to_owned(),
                return_to,
                settings: body.settings,
            },
        )
        .await
        .map_err(|e| plugin_failure(&e).refusal())?;
    Ok(Json(ConnectStartedView {
        open_url: started.open_url,
        account_ref,
    }))
}

/// `POST /v1/plugins/{plugin}/connect/finish`: the person is back; the plugin makes the account.
/// For an API client that sent the person to a `return_to` of its own; the panel lets the
/// gateway's callback page finish instead.
pub(crate) async fn finish(
    State(app): State<AppState>,
    principal: Principal,
    Path(plugin_id): Path<String>,
    Json(body): Json<ConnectFinishRequest>,
) -> Result<(StatusCode, Json<ConnectorAccountView>), Refusal> {
    require_owner(&principal)?;
    let plugin = plugin_of(&app, &plugin_id)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    // Taken here, before the plugin runs: whatever it answers, this reference is spent.
    let pending = app
        .db
        .take_pending_connect(&ctx, plugin.id(), &body.account_ref)
        .await
        .map_err(|e| failure(&e))?
        .ok_or_else(|| not_found("pending connect"))?;
    let account = complete(
        &app,
        &ctx,
        plugin.as_ref(),
        pending,
        ConnectFinish {
            account_ref: body.account_ref,
            handle: body.handle,
            params: body.params,
        },
    )
    .await
    .map_err(|e| e.refusal())?;
    Ok((
        StatusCode::CREATED,
        Json(view_of(&app, &ctx, &account).await?),
    ))
}

/// Lets `plugin` finish the connect whose `pending` was just taken, and keeps how it ended for
/// [`status`]. The one finishing step of `finish` and of the callback page.
pub(crate) async fn complete(
    app: &AppState,
    ctx: &TenantCtx,
    plugin: &dyn Plugin,
    pending: jian_store::PendingConnect,
    request: ConnectFinish,
) -> Result<ConnectorAccount, Unfinished> {
    let account_ref = request.account_ref.clone();
    let (http, allow_internal) = app.plugins.outbound();
    let host = ServerConnect {
        db: &app.db,
        ctx,
        plugin: plugin.id(),
        kinds: plugin.kinds(),
        unique_names: plugin.unique_account_names(),
        account_ref: &account_ref,
        scope: pending
            .agents
            .as_ref()
            .map_or(ConnectorScope::Shared, |agents| {
                ConnectorScope::Agents(agents.iter().map(AgentId::new).collect())
            }),
        http,
        allow_internal,
        relay: app.plugins.relay(),
        taken: Mutex::new(Some(pending)),
    };
    let connect = ConnectContext::new(&host, plugin.permissions());
    let made = match plugin.connect_finish(&connect, request).await {
        Ok(made) => app
            .db
            .connector_account(ctx, &ConnectorAccountId::new(made.id.as_str()))
            .await
            .map_err(|e| Unfinished::internal(&e))
            .and_then(|found| {
                found.ok_or_else(|| {
                    Unfinished::new(
                        StatusCode::NOT_FOUND,
                        "not_found",
                        "connector account not found",
                    )
                })
            }),
        Err(error) => Err(plugin_failure(&error)),
    };
    let outcome = match &made {
        Ok(account) => Ok(&account.id),
        Err(why) => Err(why.message.as_str()),
    };
    // The account is made whatever happens here; the screen that follows the connect then reads
    // it as expired and looks at the accounts instead.
    if let Err(error) = app
        .db
        .put_connect_outcome(ctx, plugin.id(), &account_ref, outcome)
        .await
    {
        tracing::warn!(%error, "how a connect ended could not be kept");
    }
    made
}

/// `GET /v1/plugins/{plugin}/connect/{account_ref}`: where a connect the owner started stands,
/// for the screen that waits while the person finishes in the browser.
pub(crate) async fn status(
    State(app): State<AppState>,
    principal: Principal,
    Path((plugin_id, account_ref)): Path<(String, String)>,
) -> Result<Json<ConnectStatusView>, Refusal> {
    require_owner(&principal)?;
    let plugin = plugin_of(&app, &plugin_id)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let status = app
        .db
        .connect_status(&ctx, plugin.id(), &account_ref)
        .await
        .map_err(|e| failure(&e))?
        .ok_or_else(|| not_found("connect"))?;
    Ok(Json(match status {
        ConnectStatus::Pending => ConnectStatusView::Pending,
        ConnectStatus::Failed(message) => ConnectStatusView::Failed { message },
        ConnectStatus::Connected(id) => {
            let account = app
                .db
                .connector_account(&ctx, &id)
                .await
                .map_err(|e| failure(&e))?
                .ok_or_else(|| not_found("connect"))?;
            ConnectStatusView::Connected {
                account: view_of(&app, &ctx, &account).await?,
            }
        }
    }))
}

#[cfg(test)]
mod tests;
