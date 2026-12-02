//! The accounts of one plugin as its settings screen shows them, and changing one:
//! `GET /v1/plugins/{plugin}/accounts` and `PUT /v1/plugins/{plugin}/accounts/{id}`.
//!
//! The list says how each account is reached (the plugin's own words, never a secret) and whether
//! it works. Whether it works is read from what the plugin already knows, so listing never waits
//! on a service; an account it has not read yet is asked behind the answer, and the screen asks
//! again while the status is `checking`.
//!
//! A change is tried like an addition: the account must work with the new settings, and when it
//! does not, what was there is put back and the person is told why.

use std::collections::HashSet;
use std::sync::{Mutex, OnceLock};

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use jian_plugin_api::{PluginError, Readiness, Secret as PluginSecret};
use jian_protocol::plugins::{
    AccountStatusView, PluginAccountView, PluginAccountsList, UpdatePluginAccountRequest,
};
use jian_store::secrets::Secret;
use jian_store::{ConnectorAccount, ConnectorAccountId, ConnectorAccountPatch, TenantCtx};

use crate::AppState;
use crate::connectors::accounts::{view_of, views};
use crate::connectors::plugin_tools::scoped;
use crate::http::auth::Principal;
use crate::http::guard::spawn_catching;
use crate::http::shared::failure;
use crate::http::{Refusal, not_found, refuse, require_owner, tenant_ctx};

fn bad(code: &str, why: &str) -> Refusal {
    refuse(StatusCode::BAD_REQUEST, code, why)
}

/// The accounts whose status is being read behind a list, `tenant/account`.
fn refreshing() -> &'static Mutex<HashSet<String>> {
    static REFRESHING: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    REFRESHING.get_or_init(Mutex::default)
}

/// Asks the service for the account's tools after the answer is sent. One that is slow or down is
/// remembered by the plugin, which is what the next list says.
fn refresh_behind(app: &AppState, ctx: &TenantCtx, account: ConnectorAccount) {
    // The screen asks again every 2 s while an account is `checking`, and a slow one outlasts
    // that: one ask per account at a time.
    let key = format!("{}/{}", ctx.id(), account.id.as_str());
    if !refreshing()
        .lock()
        .is_ok_and(|mut set| set.insert(key.clone()))
    {
        return;
    }
    let (app, ctx) = (app.clone(), ctx.clone());
    spawn_catching(ctx.id().clone(), "account status", async move {
        let _ = app.plugins.probe(&app.db, &ctx, &account).await;
        if let Ok(mut set) = refreshing().lock() {
            set.remove(&key);
        }
    });
}

async fn secret_of(
    app: &AppState,
    ctx: &TenantCtx,
    account: &ConnectorAccount,
) -> Result<Option<PluginSecret>, Refusal> {
    Ok(app
        .db
        .connector_account_secret(ctx, &account.id)
        .await
        .map_err(|e| failure(&e))?
        .map(|secret| PluginSecret::new(secret.expose())))
}

/// One account as the settings list shows it.
async fn account_view(
    app: &AppState,
    ctx: &TenantCtx,
    account: &ConnectorAccount,
    shown: jian_protocol::connectors::ConnectorAccountView,
) -> Result<PluginAccountView, Refusal> {
    let mut out = PluginAccountView {
        account: shown,
        details: serde_json::Value::Null,
        status: AccountStatusView::Checking,
        tool_count: None,
        problem: None,
    };
    let Some(plugin) = app.plugins.plugin(&account.plugin) else {
        out.status = AccountStatusView::Failed;
        out.problem = Some("no plugin of this build runs this account".to_owned());
        return Ok(out);
    };
    let secret = secret_of(app, ctx, account).await?;
    let details = plugin.account_details(&scoped(account).account, secret.as_ref());
    out.details = details.shown;
    if let Some(why) = details.broken {
        out.status = AccountStatusView::Failed;
        out.problem = Some(why);
        return Ok(out);
    }
    if details.needs_sign_in {
        out.status = AccountStatusView::NeedsSignIn;
        return Ok(out);
    }
    let (readiness, tools, problem) = app.plugins.account_state(account);
    match (readiness, problem) {
        (Readiness::Ready, _) => {
            out.status = AccountStatusView::Connected;
            out.tool_count = u32::try_from(tools).ok();
        }
        (Readiness::Stale, _) => {
            out.status = AccountStatusView::Connected;
            out.tool_count = u32::try_from(tools).ok();
            refresh_behind(app, ctx, account.clone());
        }
        (Readiness::Missing, Some(why)) => {
            out.status = AccountStatusView::Failed;
            out.problem = Some(why);
            refresh_behind(app, ctx, account.clone());
        }
        (Readiness::Missing, None) => refresh_behind(app, ctx, account.clone()),
    }
    Ok(out)
}

/// `GET /v1/plugins/{plugin}/accounts`: the plugin's accounts, oldest first. 404 for a plugin
/// this build does not carry.
pub(crate) async fn list(
    State(app): State<AppState>,
    principal: Principal,
    Path(plugin_id): Path<String>,
) -> Result<Json<PluginAccountsList>, Refusal> {
    require_owner(&principal)?;
    app.plugins
        .plugin(&plugin_id)
        .ok_or_else(|| not_found("plugin"))?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let accounts = app
        .db
        .plugin_connector_accounts(&ctx, &plugin_id)
        .await
        .map_err(|e| failure(&e))?;
    let shown = views(&app, &ctx, &accounts).await?;
    let mut items = Vec::with_capacity(accounts.len());
    for (account, shown) in accounts.iter().zip(shown) {
        items.push(account_view(&app, &ctx, account, shown).await?);
    }
    Ok(Json(PluginAccountsList { items }))
}

/// `PUT /v1/plugins/{plugin}/accounts/{id}`: changes an account as its plugin reads the settings.
/// The account is tried with the change; when it does not work, nothing changes (the name
/// included) and the answer is a 400 with the reason.
pub(crate) async fn update(
    State(app): State<AppState>,
    principal: Principal,
    Path((plugin_id, id)): Path<(String, String)>,
    Json(body): Json<UpdatePluginAccountRequest>,
) -> Result<Json<PluginAccountView>, Refusal> {
    require_owner(&principal)?;
    let plugin = app
        .plugins
        .plugin(&plugin_id)
        .ok_or_else(|| not_found("plugin"))?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let id = ConnectorAccountId::new(id);
    let account = app
        .db
        .connector_account(&ctx, &id)
        .await
        .map_err(|e| failure(&e))?
        .filter(|a| a.plugin == plugin_id)
        .ok_or_else(|| not_found("connector account"))?;
    let name = body.name.trim().to_owned();
    if name.is_empty() {
        return Err(bad("invalid_input", "an account needs a name"));
    }
    let held = app
        .db
        .connector_account_secret(&ctx, &account.id)
        .await
        .map_err(|e| failure(&e))?;
    let edit = plugin
        .edit_account(
            &scoped(&account).account,
            held.as_ref()
                .map(|secret| PluginSecret::new(secret.expose()))
                .as_ref(),
            &name,
            &body.settings,
        )
        .map_err(|error| match error {
            PluginError::Unsupported => {
                bad("unsupported", "this account has no settings to change")
            }
            other => bad("invalid_input", &other.to_string()),
        })?;
    let kept = edit.secret.map(|s| Secret::new(s.expose()));
    let unique_name = Some(plugin.unique_account_names());
    let rename = |to: &str| ConnectorAccountPatch {
        name: Some(to.to_owned()),
        scope: None,
        unique_name,
    };

    // Rename, settings and secret are written one after the other; whatever fails after the first
    // of them puts all of them back.
    let put = async {
        if name != account.name {
            app.db
                .update_connector_account(&ctx, &id, &rename(&name))
                .await
                .map_err(|e| failure(&e))?;
        }
        let changed = app
            .db
            .replace_connector(&ctx, &id, &edit.config, kept.as_ref())
            .await
            .map_err(|e| failure(&e))?
            .ok_or_else(|| not_found("connector account"))?;
        if edit.try_it
            && let Err(why) = app.plugins.probe(&app.db, &ctx, &changed).await
        {
            return Err(bad("account_unreachable", &why));
        }
        Ok(())
    };
    if let Err(refusal) = put.await {
        // Taken back: an account that stopped working would sit in the list until someone noticed.
        let _ = app
            .db
            .replace_connector(&ctx, &id, &account.config, held.as_ref())
            .await;
        if name != account.name {
            let _ = app
                .db
                .update_connector_account(&ctx, &id, &rename(&account.name))
                .await;
        }
        return Err(refusal);
    }
    let latest = app
        .db
        .connector_account(&ctx, &id)
        .await
        .map_err(|e| failure(&e))?
        .ok_or_else(|| not_found("connector account"))?;
    let shown = view_of(&app, &ctx, &latest).await?;
    Ok(Json(account_view(&app, &ctx, &latest, shown).await?))
}
