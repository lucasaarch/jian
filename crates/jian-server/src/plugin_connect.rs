//! The generic connect routes: `POST /v1/plugins/{plugin}/connect` and `…/connect/finish`.
//!
//! Which service is behind them is the plugin's to say ([`Plugin::connect_start`] and
//! [`Plugin::connect_finish`]); the gateway mints the reference, checks where the person returns
//! to, keeps what the plugin remembers between the two calls in the tenant's store for
//! [`PENDING_CONNECT_TTL`](jian_store::PENDING_CONNECT_TTL), and creates the account the plugin
//! asks for. Only the home's owner connects.
//!
//! A pending connect is taken, not read: a second `finish` for the same reference, an expired
//! one, one for another plugin (which leaves it usable by its own) or another tenant's, is a 404 and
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
    HttpResponse, NewAccount, PendingConnect, Plugin, PluginError,
};
use jian_protocol::connectors::{
    ConnectFinishRequest, ConnectStartRequest, ConnectStartedView, ConnectorAccountView,
    ConnectorScopeView,
};
use jian_store::{
    AgentId, ConnectorAccount, ConnectorAccountId, ConnectorScope, Database,
    MAX_CONNECTOR_NAME_CHARS, NewConnectorAccount, NewPendingConnect, TenantCtx,
};
use url::Url;

use crate::auth::Principal;
use crate::connector_accounts::view_of;
use crate::http::{Refusal, not_found, refuse, require_owner, tenant_ctx};
use crate::plugin_host::send;
use crate::plugin_tools::scoped;
use crate::workspace::failure;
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
/// URL (same origin, and a path at or below the public URL's), with no credentials in it. The
/// desktop app's own origins count too in the local build.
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
    #[cfg(feature = "local")]
    if crate::desktop_origin(&target.origin().ascii_serialization()) || loopback(&target) {
        return true;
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

/// An http address on this machine, whatever the port: where the desktop app has a sign-in come
/// back to, since authorization servers take plain http only for loopback (RFC 8252). Only the
/// local build trusts it; it is not a CORS origin, which stays the fixed desktop list.
#[cfg(feature = "local")]
fn loopback(target: &Url) -> bool {
    target.scheme() == "http"
        && matches!(
            target.host(),
            Some(
                url::Host::Domain("localhost")
                    | url::Host::Ipv4(std::net::Ipv4Addr::LOCALHOST)
                    | url::Host::Ipv6(std::net::Ipv6Addr::LOCALHOST)
            )
        )
}

fn new_account_ref() -> Result<String, Refusal> {
    let mut bytes = [0_u8; 16];
    getrandom::fill(&mut bytes).map_err(|_| {
        refuse(
            StatusCode::INTERNAL_SERVER_ERROR,
            "internal",
            "internal error",
        )
    })?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

/// How a plugin's failure to connect is told: what it refused is the caller's to fix, the rest
/// is not.
fn plugin_failure(error: &PluginError) -> Refusal {
    match error {
        PluginError::Unsupported => refuse(
            StatusCode::BAD_REQUEST,
            "unsupported",
            "this plugin cannot be connected this way",
        ),
        PluginError::Host(HostError::Refused(why)) => {
            refuse(StatusCode::BAD_REQUEST, "refused", why)
        }
        other => {
            tracing::warn!(%other, "a plugin failed to connect an account");
            refuse(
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
    if !return_to_is_ours(&body.return_to, app.settings.public_url.as_ref()) {
        let why = if app.settings.public_url.is_none() {
            "this gateway has no public URL; set JIAN_PUBLIC_URL (or --public-url) to connect plugins"
        } else {
            "return_to must be an address of this gateway"
        };
        return Err(refuse(StatusCode::BAD_REQUEST, "invalid_return_to", why));
    }
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let account_ref = new_account_ref()?;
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
        taken: Mutex::new(None),
    };
    let connect = ConnectContext::new(&host, plugin.permissions());
    let started = plugin
        .connect_start(
            &connect,
            ConnectStart {
                account_ref: account_ref.clone(),
                name: name.to_owned(),
                return_to: body.return_to,
                settings: body.settings,
            },
        )
        .await
        .map_err(|e| plugin_failure(&e))?;
    Ok(Json(ConnectStartedView {
        open_url: started.open_url,
        account_ref,
    }))
}

/// `POST /v1/plugins/{plugin}/connect/finish`: the person is back; the plugin makes the account.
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
    let (http, allow_internal) = app.plugins.outbound();
    let host = ServerConnect {
        db: &app.db,
        ctx: &ctx,
        plugin: plugin.id(),
        kinds: plugin.kinds(),
        unique_names: plugin.unique_account_names(),
        account_ref: &body.account_ref,
        scope: pending
            .agents
            .as_ref()
            .map_or(ConnectorScope::Shared, |agents| {
                ConnectorScope::Agents(agents.iter().map(AgentId::new).collect())
            }),
        http,
        allow_internal,
        taken: Mutex::new(Some(pending)),
    };
    let connect = ConnectContext::new(&host, plugin.permissions());
    let made = plugin
        .connect_finish(
            &connect,
            ConnectFinish {
                account_ref: body.account_ref.clone(),
                handle: body.handle,
                params: body.params,
            },
        )
        .await
        .map_err(|e| plugin_failure(&e))?;
    let account = app
        .db
        .connector_account(&ctx, &ConnectorAccountId::new(made.id.as_str()))
        .await
        .map_err(|e| failure(&e))?
        .ok_or_else(|| not_found("connector account"))?;
    Ok((
        StatusCode::CREATED,
        Json(view_of(&app, &ctx, &account).await?),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ours(public: &str, return_to: &str) -> bool {
        return_to_is_ours(return_to, Some(&PublicUrl::parse(public).unwrap()))
    }

    #[test]
    fn return_to_sits_under_the_public_url_and_nowhere_else() {
        let base = "https://jian.example.com";
        assert!(ours(base, "https://jian.example.com/settings/connect?x=1"));
        assert!(ours(base, "https://jian.example.com"));
        assert!(!ours(base, "https://evil.example.com/settings"));
        assert!(!ours(base, "https://jian.example.com.evil.com/"));
        assert!(!ours(base, "https://jian.example.com@evil.com/"));
        assert!(!ours(base, "https://user:pw@jian.example.com/"));
        assert!(!ours(base, "http://jian.example.com/"));
        assert!(!ours(base, "https://jian.example.com:8443/"));
        assert!(!ours(base, "//evil.example.com/"));
        assert!(!ours(base, "javascript:alert(1)"));
        assert!(!ours(base, "/relative"));
        assert!(ours("https://x.com/panel", "https://x.com/panel/a"));
        assert!(!ours("https://x.com/panel", "https://x.com/panelx"));
        assert!(!ours("https://x.com/panel", "https://x.com/other"));
    }

    #[test]
    fn a_loopback_return_to_is_ours_only_on_the_local_build() {
        let base = "https://jian.example.com";
        for return_to in [
            "http://127.0.0.1:1/jian/settings",
            "http://localhost:5173/x",
            "http://[::1]:9/x",
        ] {
            assert_eq!(
                ours(base, return_to),
                cfg!(feature = "local"),
                "{return_to}"
            );
        }
        // Never a host that only looks like loopback, nor a credentialed one.
        assert!(!ours(base, "http://127.0.0.1.evil.com/"));
        assert!(!ours(base, "http://localhost@evil.com/"));
        assert!(!ours(base, "https://evil.com/?http://127.0.0.1/"));
    }

    #[test]
    fn without_a_public_url_nothing_is_ours() {
        assert!(!return_to_is_ours("https://jian.example.com/", None));
    }
}
