//! The generic connect routes: `POST /v1/plugins/{plugin}/connect` and `…/connect/finish`, and
//! the public callback a browser-connected plugin's attempt ends at (see [`callback`]).
//!
//! Which service is behind them is the plugin's to say ([`Plugin::connect_start`] and
//! [`Plugin::connect_finish`]); the gateway mints the reference, checks where the person returns
//! to, keeps what the plugin remembers between the two calls in the tenant's store for
//! [`PENDING_CONNECT_TTL`](jian_store::PENDING_CONNECT_TTL), and creates the account the plugin
//! asks for. Only the home's owner connects.
//!
//! A pending connect is taken, not read: a second `finish` for the same reference, an expired one,
//! one for another plugin (which leaves it usable by its own) or another tenant's, is a 404 and
//! creates nothing. The owner's `finish` and the public callback both end in [`finish_pending`],
//! so there is one way an attempt becomes an account.

mod callback;
mod host;

pub(crate) use callback::callback;
pub(crate) use host::ServerConnect;

use std::sync::Mutex;

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use jian_plugin_api::{
    ConnectContext, ConnectFinish, ConnectStart, HostError, Plugin, PluginError,
};
use jian_protocol::connectors::{
    ConnectFinishRequest, ConnectStartRequest, ConnectStartedView, ConnectStatusView,
    ConnectorAccountView, ConnectorScopeView,
};
use jian_store::{
    AgentId, ConnectStatus, ConnectorAccount, ConnectorAccountId, ConnectorScope,
    MAX_CONNECTOR_NAME_CHARS, StoreError, TenantCtx,
};
use serde_json::Value;
use url::Url;

use crate::connectors::accounts::view_of;
use crate::http::auth::Principal;
use crate::http::shared::failure;
use crate::http::{Refusal, not_found, refuse, require_owner, tenant_ctx};
use crate::{AppState, PublicUrl};

/// The most bytes of a `return_to` address.
const MAX_RETURN_TO_BYTES: usize = 2048;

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

/// How a plugin's failure to connect is told: its status, its code and words a person may read.
/// What it refused is the caller's to fix, the rest is not; no secret is in the words.
fn plugin_failure_parts(error: &PluginError) -> (StatusCode, &'static str, String) {
    match error {
        PluginError::Unsupported => (
            StatusCode::BAD_REQUEST,
            "unsupported",
            "this plugin cannot be connected this way".to_owned(),
        ),
        PluginError::Host(HostError::Refused(why)) => {
            (StatusCode::BAD_REQUEST, "refused", why.clone())
        }
        PluginError::Host(error @ HostError::NameTaken) => {
            (StatusCode::BAD_REQUEST, "refused", error.to_string())
        }
        PluginError::Host(HostError::RelayNotConfigured) => (
            StatusCode::SERVICE_UNAVAILABLE,
            "not_configured",
            "relay not configured".to_owned(),
        ),
        PluginError::Host(HostError::RelayRefused { message, .. }) => {
            (StatusCode::BAD_REQUEST, "refused", message.clone())
        }
        other => {
            tracing::warn!(%other, "a plugin failed to connect an account");
            (
                StatusCode::BAD_GATEWAY,
                "connect_failed",
                "the plugin could not connect the account".to_owned(),
            )
        }
    }
}

fn plugin_failure(error: &PluginError) -> Refusal {
    let (status, code, words) = plugin_failure_parts(error);
    refuse(status, code, &words)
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
    if body
        .return_to
        .as_deref()
        .is_some_and(|return_to| !return_to_is_ours(return_to, app.settings.public_url.as_ref()))
        || (body.return_to.is_none() && app.settings.public_url.is_none())
    {
        let why = if app.settings.public_url.is_none() {
            "this gateway has no public URL; set JIAN_PUBLIC_URL (or --public-url) to connect plugins"
        } else {
            "return_to must be an address of this gateway"
        };
        return Err(refuse(StatusCode::BAD_REQUEST, "invalid_return_to", why));
    }
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let account_ref = new_account_ref()?;
    // `return_to_is_ours` held, so there is a public URL; the ids are URL-safe by construction
    // (a tenant id, a plugin id, base64url), and one that is not is the gateway's own bug.
    let callback_url = app
        .settings
        .public_url
        .as_ref()
        .and_then(|public| public.plugin_callback(plugin.id(), ctx.id().as_str(), &account_ref))
        .ok_or_else(|| {
            tracing::error!(
                plugin = plugin.id(),
                "no public callback address for a plugin"
            );
            refuse(
                StatusCode::INTERNAL_SERVER_ERROR,
                "internal",
                "internal error",
            )
        })?;
    let return_to = body.return_to.unwrap_or_else(|| callback_url.clone());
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
                callback_url,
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

/// Why [`finish_pending`] made no account.
pub(crate) enum FinishFailure {
    /// No pending connect of this plugin under this reference in this tenant: never minted, used,
    /// expired, another plugin's or another tenant's. One answer for all, so none is told apart.
    NotFound,
    /// The plugin refused or failed.
    Plugin(PluginError),
    /// The store failed.
    Store(StoreError),
}

/// Ends the attempt `account_ref` of `plugin` in `ctx`'s tenant: takes the pending connect, so the
/// reference is spent whatever the plugin answers, lets the plugin make the account and reads it
/// back.
pub(crate) async fn finish_pending(
    app: &AppState,
    ctx: &TenantCtx,
    plugin: &std::sync::Arc<dyn Plugin>,
    account_ref: &str,
    handle: Option<String>,
    params: Value,
) -> Result<ConnectorAccount, FinishFailure> {
    let pending = app
        .db
        .take_pending_connect(ctx, plugin.id(), account_ref)
        .await
        .map_err(FinishFailure::Store)?
        .ok_or(FinishFailure::NotFound)?;
    let (http, allow_internal) = app.plugins.outbound();
    let host = ServerConnect {
        db: &app.db,
        ctx,
        plugin: plugin.id(),
        kinds: plugin.kinds(),
        unique_names: plugin.unique_account_names(),
        account_ref,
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
    let made = match plugin
        .connect_finish(
            &connect,
            ConnectFinish {
                account_ref: account_ref.to_owned(),
                handle,
                params,
            },
        )
        .await
    {
        Ok(made) => made,
        Err(error) => {
            let message = plugin_failure_parts(&error).2;
            if let Err(store_error) = app
                .db
                .put_connect_outcome(ctx, plugin.id(), account_ref, Err(&message))
                .await
            {
                tracing::warn!(%store_error, plugin = plugin.id(), "how a failed connect ended could not be kept");
            }
            return Err(FinishFailure::Plugin(error));
        }
    };
    let account = app
        .db
        .connector_account(ctx, &ConnectorAccountId::new(made.id.as_str()))
        .await
        .map_err(FinishFailure::Store)?
        .ok_or(FinishFailure::Store(StoreError::Vanished))?;
    if let Err(error) = app
        .db
        .put_connect_outcome(ctx, plugin.id(), account_ref, Ok(&account.id))
        .await
    {
        tracing::warn!(%error, plugin = plugin.id(), "how a connect ended could not be kept");
    }
    Ok(account)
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
    let account = finish_pending(
        &app,
        &ctx,
        plugin,
        &body.account_ref,
        body.handle,
        body.params,
    )
    .await
    .map_err(|failed| match failed {
        FinishFailure::NotFound => not_found("pending connect"),
        FinishFailure::Plugin(error) => plugin_failure(&error),
        FinishFailure::Store(error) => failure(&error),
    })?;
    Ok((
        StatusCode::CREATED,
        Json(view_of(&app, &ctx, &account).await?),
    ))
}

/// `GET /v1/plugins/{plugin}/connect/{account_ref}`: where a connect stands for the browser flow.
pub(crate) async fn status(
    State(app): State<AppState>,
    principal: Principal,
    Path((plugin_id, account_ref)): Path<(String, String)>,
) -> Result<axum::Json<ConnectStatusView>, Refusal> {
    require_owner(&principal)?;
    let plugin = plugin_of(&app, &plugin_id)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let status = app
        .db
        .connect_status(&ctx, plugin.id(), &account_ref)
        .await
        .map_err(|error| failure(&error))?
        .ok_or_else(|| not_found("connect"))?;
    Ok(axum::Json(match status {
        ConnectStatus::Pending => ConnectStatusView::Pending,
        ConnectStatus::Failed(message) => ConnectStatusView::Failed { message },
        ConnectStatus::Connected(id) => {
            let account = app
                .db
                .connector_account(&ctx, &id)
                .await
                .map_err(|error| failure(&error))?
                .ok_or_else(|| not_found("connect"))?;
            ConnectStatusView::Connected {
                account: view_of(&app, &ctx, &account).await?,
            }
        }
    }))
}

#[cfg(test)]
mod tests;
