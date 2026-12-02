//! Listing and changing MCP servers: `GET /v1/mcp-servers` and `PUT /v1/mcp-servers/{id}`.
//!
//! The list is the settings screen's: each server with how it is reached (names of its headers
//! and variables, never their values) and whether it works. Whether it works is read from what the
//! plugin already knows, so listing never waits on a server; one it has not read yet is asked
//! behind the answer, and the screen asks again while the status is `checking`.
//!
//! A change is tried like an addition: the server must answer with the new settings, and when it
//! does not, what was there is put back and the person is told why.

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use jian_plugin_api::{Readiness, Secret as PluginSecret};
use jian_plugin_mcp::MCP_ID;
use jian_plugin_mcp::account::{NewServer, build};
use jian_plugin_mcp::config::{Auth, Credentials, ServerConfig, Transport};
use jian_protocol::mcp::{
    McpAuthView, McpServerView, McpServersList, McpStatusView, McpTransportView,
    UpdateMcpServerRequest,
};
use jian_store::secrets::Secret;
use jian_store::{
    ConnectorAccount, ConnectorAccountId, ConnectorAccountPatch, TenantCtx, Viewer,
    can_manage_connector,
};
use serde_json::Value;
use std::collections::{BTreeMap, HashSet};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::AppState;
use crate::auth::Principal;
use crate::connector_accounts::views;
use crate::guard::spawn_catching;
use crate::http::{Refusal, forbidden, not_found, refuse, tenant_ctx};
use crate::workspace::{failure, viewer};

/// The settings keys `build` writes; the others belong to something else and survive an edit.
const BUILT: [&str; 9] = [
    "transport",
    "url",
    "auth",
    "headers",
    "oauthClientId",
    "command",
    "args",
    "env",
    "revision",
];

fn bad(code: &str, why: &str) -> Refusal {
    refuse(StatusCode::BAD_REQUEST, code, why)
}

/// The vault's secret of an account as the plugin reads it.
async fn credentials(
    app: &AppState,
    ctx: &TenantCtx,
    account: &ConnectorAccount,
) -> Result<Option<Credentials>, Refusal> {
    let secret = app
        .db
        .connector_account_secret(ctx, &account.id)
        .await
        .map_err(|e| failure(&e))?;
    Ok(secret.map(|secret| Credentials::read(&PluginSecret::new(secret.expose()))))
}

/// Asks the server for its tools after the answer is sent. One that is slow or down is
/// remembered by the plugin, which is what the next list says.
fn refresh_behind(app: &AppState, ctx: &TenantCtx, account: ConnectorAccount) {
    // The panel asks again every 2 s while a server is `checking`, and a slow one (a command that
    // takes its time to start) outlasts that: one ask per account at a time.
    let key = format!("{}/{}", ctx.id(), account.id.as_str());
    if !refreshing()
        .lock()
        .is_ok_and(|mut set| set.insert(key.clone()))
    {
        return;
    }
    let (app, ctx) = (app.clone(), ctx.clone());
    spawn_catching(ctx.id().clone(), "mcp server status", async move {
        // The reason is kept by the plugin and read by the next list.
        let _ = app.plugins.probe(&app.db, &ctx, &account).await;
        if let Ok(mut set) = refreshing().lock() {
            set.remove(&key);
        }
    });
}

/// The accounts whose status is being read behind a list, `tenant/account`.
fn refreshing() -> &'static Mutex<HashSet<String>> {
    static REFRESHING: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    REFRESHING.get_or_init(Mutex::default)
}

/// One server as the settings list shows it.
async fn server_view(
    app: &AppState,
    ctx: &TenantCtx,
    account: &ConnectorAccount,
    shown: jian_protocol::connectors::ConnectorAccountView,
) -> Result<McpServerView, Refusal> {
    let mut out = McpServerView {
        account: shown,
        transport: McpTransportView::Http,
        url: None,
        command: None,
        args: Vec::new(),
        auth: McpAuthView::None,
        headers: Vec::new(),
        env: Vec::new(),
        oauth_client_id: None,
        status: McpStatusView::Checking,
        tool_count: None,
        problem: None,
    };
    let config = match ServerConfig::parse(&account.config) {
        Ok(config) => config,
        Err(error) => {
            out.status = McpStatusView::Failed;
            out.problem = Some(error.to_string());
            return Ok(out);
        }
    };
    out.transport = match config.transport {
        Transport::Http => McpTransportView::Http,
        Transport::Stdio => McpTransportView::Stdio,
    };
    out.auth = match config.auth {
        Auth::None => McpAuthView::None,
        Auth::Headers => McpAuthView::Headers,
        Auth::Oauth => McpAuthView::Oauth,
    };
    out.url = config.url.clone();
    out.command = config.command.clone();
    out.args = config.args.clone();
    out.headers = config.headers.iter().map(|h| h.name.clone()).collect();
    out.env = config.env.iter().map(|v| v.name.clone()).collect();
    out.oauth_client_id = config.oauth_client_id.clone();

    if config.auth == Auth::Oauth {
        let signed_in = credentials(app, ctx, account)
            .await?
            .and_then(|c| c.oauth)
            .is_some_and(|o| o.access_token.is_some() || o.refresh_token.is_some());
        if !signed_in {
            out.status = McpStatusView::NeedsSignIn;
            return Ok(out);
        }
    }
    let (readiness, tools, problem) = app.plugins.account_state(account);
    match (readiness, problem) {
        (Readiness::Ready, _) => {
            out.status = McpStatusView::Connected;
            out.tool_count = u32::try_from(tools).ok();
        }
        (Readiness::Stale, _) => {
            out.status = McpStatusView::Connected;
            out.tool_count = u32::try_from(tools).ok();
            refresh_behind(app, ctx, account.clone());
        }
        (Readiness::Missing, Some(why)) => {
            out.status = McpStatusView::Failed;
            out.problem = Some(why);
            refresh_behind(app, ctx, account.clone());
        }
        (Readiness::Missing, None) => refresh_behind(app, ctx, account.clone()),
    }
    Ok(out)
}

/// `GET /v1/mcp-servers`: the MCP servers the caller sees, oldest first.
pub(crate) async fn list(
    State(app): State<AppState>,
    principal: Principal,
) -> Result<Json<McpServersList>, Refusal> {
    let viewer = viewer(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let mut accounts = Vec::new();
    let mut after = None;
    loop {
        let page = app
            .db
            .list_connector_accounts(&ctx, &viewer, after, 100)
            .await
            .map_err(|e| failure(&e))?;
        accounts.extend(page.items.into_iter().filter(|a| a.plugin == MCP_ID));
        match page.next {
            Some(next) => after = Some(next),
            None => break,
        }
    }
    let shown = views(&app, &ctx, &accounts, &viewer).await?;
    let mut items = Vec::with_capacity(accounts.len());
    for (account, shown) in accounts.iter().zip(shown) {
        items.push(server_view(&app, &ctx, account, shown).await?);
    }
    Ok(Json(McpServersList { items }))
}

/// A header or variable as it will be kept: the typed value, or the saved one when none is typed.
fn resolved(
    typed: BTreeMap<String, Option<String>>,
    saved: &BTreeMap<String, String>,
    what: &str,
) -> Result<BTreeMap<String, String>, Refusal> {
    typed
        .into_iter()
        .map(|(name, value)| {
            let value = value
                .or_else(|| saved.get(&name).cloned())
                .ok_or_else(|| bad("invalid_input", &format!("{what} {name} has no value")))?;
            Ok((name, value))
        })
        .collect()
}

/// `PUT /v1/mcp-servers/{id}`: changes how a server is reached, its creator or an admin. The
/// server is tried with the change; when it does not answer, nothing changes and the answer is a
/// 400 with the reason. A server that signs in with OAuth and has not yet is not tried.
pub(crate) async fn update(
    State(app): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
    Json(body): Json<UpdateMcpServerRequest>,
) -> Result<Json<McpServerView>, Refusal> {
    let viewer = viewer(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let id = ConnectorAccountId::new(id);
    let account = app
        .db
        .connector_account(&ctx, &viewer, &id)
        .await
        .map_err(|e| failure(&e))?
        .filter(|a| a.plugin == MCP_ID)
        .ok_or_else(|| not_found("MCP server"))?;
    if !can_manage_connector(&account, &viewer) {
        return Err(forbidden("only its creator or an admin may change it"));
    }
    let name = body.name.trim().to_owned();
    if name.is_empty() {
        return Err(bad("invalid_input", "a server needs a name"));
    }
    let old =
        ServerConfig::parse(&account.config).map_err(|e| bad("invalid_input", &e.to_string()))?;
    let saved = credentials(&app, &ctx, &account).await?.unwrap_or_default();
    let url = body.url.map(|u| u.trim().to_owned());
    // The tokens belong to the address and the client they were given for.
    let keeps_login = body.oauth
        && old.auth == Auth::Oauth
        && old.url.as_deref().map(str::trim) == url.as_deref()
        && old.oauth_client_id == body.oauth_client_id;
    let server = NewServer {
        transport: old.transport,
        url,
        headers: resolved(body.headers, &saved.headers, "header")?,
        command: body.command,
        args: body.args,
        env: resolved(body.env, &saved.env, "variable")?,
        oauth: body.oauth,
        oauth_client_id: body.oauth_client_id,
    };
    let (mut config, secret) = build(&server).map_err(|why| bad("invalid_input", &why))?;
    let mut secret = secret;
    let mut signed_in = false;
    if keeps_login && let Some(login) = saved.oauth.clone() {
        signed_in = login.access_token.is_some() || login.refresh_token.is_some();
        let mut sealed = secret
            .as_ref()
            .map_or_else(Credentials::default, Credentials::read);
        sealed.oauth = Some(login);
        secret = Some(
            sealed
                .seal()
                .map_err(|e| bad("invalid_input", &e.to_string()))?,
        );
    }
    // What `build` does not write (the tools switched off) is not the form's to drop.
    if let (Some(old), Some(new)) = (account.config.as_object(), config.as_object_mut()) {
        for (key, value) in old {
            if !BUILT.contains(&key.as_str()) {
                new.entry(key.clone()).or_insert_with(|| value.clone());
            }
        }
    }
    // Only the values of the credentials may have changed, which the settings do not show: the
    // plugin trusts what it read for the settings it read them with, so they must differ. Each
    // attempt has its own number: a failed one is taken back, and a plugin that remembers its
    // failure for these settings would otherwise answer the corrected retry without asking.
    let before = account
        .config
        .get("revision")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let attempt = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| u64::try_from(since.as_micros()).unwrap_or(0));
    config["revision"] = Value::from((before + 1).max(attempt));
    let old_secret = app
        .db
        .connector_account_secret(&ctx, &account.id)
        .await
        .map_err(|e| failure(&e))?;
    let kept = secret.map(|s| Secret::new(s.expose()));

    // Rename, settings and secret are written one after the other; whatever fails after the first
    // of them puts all of them back.
    let put = async {
        if name != account.name {
            rename(&app, &ctx, &viewer, &id, &name).await?;
        }
        let changed = app
            .db
            .replace_connector(&ctx, &viewer, &id, &config, kept.as_ref())
            .await
            .map_err(|e| failure(&e))?
            .ok_or_else(|| not_found("MCP server"))?;
        let needs_login = body.oauth && !signed_in;
        if !needs_login && let Err(why) = app.plugins.probe(&app.db, &ctx, &changed).await {
            return Err(bad("server_unreachable", &why));
        }
        Ok(())
    };
    if let Err(refusal) = put.await {
        // Taken back: a server that stopped working would sit in the list until someone noticed.
        let _ = app
            .db
            .replace_connector(&ctx, &viewer, &id, &account.config, old_secret.as_ref())
            .await;
        if name != account.name {
            let _ = rename(&app, &ctx, &viewer, &id, &account.name).await;
        }
        return Err(refusal);
    }
    let latest = app
        .db
        .connector_account(&ctx, &viewer, &id)
        .await
        .map_err(|e| failure(&e))?
        .ok_or_else(|| not_found("MCP server"))?;
    let shown = views(&app, &ctx, std::slice::from_ref(&latest), &viewer)
        .await?
        .pop()
        .ok_or_else(|| not_found("MCP server"))?;
    Ok(Json(server_view(&app, &ctx, &latest, shown).await?))
}

async fn rename(
    app: &AppState,
    ctx: &TenantCtx,
    viewer: &Viewer,
    id: &ConnectorAccountId,
    name: &str,
) -> Result<(), Refusal> {
    let patch = ConnectorAccountPatch {
        name: Some(name.to_owned()),
        scope: None,
    };
    app.db
        .update_connector_account(ctx, viewer, id, &patch)
        .await
        .map_err(|e| failure(&e))?
        .map(|_| ())
        .ok_or_else(|| not_found("MCP server"))
}
