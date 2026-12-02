//! Connector accounts: `/v1/connector-accounts*`.
//!
//! Whoever is signed in to the home sees and changes every account; one that does not exist is a
//! 404. A body carries neither the secret nor the plugin's settings.
//! Accounts are made by a plugin's own flow (`POST /v1/plugins/{plugin}/accounts`, a sign-in),
//! not by a route here: what an account needs to be made, and tried, is the plugin's to say.

use std::collections::HashMap;

use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use jian_plugin_api::{PluginError, shadows};
use jian_protocol::connectors::{
    ConnectorAccountView, ConnectorAccountsPage, ConnectorScopeView, UpdateConnectorAccountRequest,
};
use jian_store::{
    AgentId, ConnectorAccount, ConnectorAccountId, ConnectorAccountPatch, ConnectorScope, TenantCtx,
};
use serde::Deserialize;

use crate::AppState;
use crate::auth::Principal;
use crate::http::{Refusal, not_found, refuse, require_owner, tenant_ctx};
use crate::item_threads::agent_of;
use crate::plugin_tools::scoped;
use crate::workspace::{DEFAULT_PAGE, cursor, failure};

#[derive(Deserialize)]
pub(crate) struct ListQuery {
    cursor: Option<String>,
    limit: Option<u32>,
}

pub(crate) fn view(account: &ConnectorAccount) -> ConnectorAccountView {
    ConnectorAccountView {
        id: account.id.to_string(),
        plugin: account.plugin.clone(),
        kind: account.kind.clone(),
        name: account.name.clone(),
        scope: match &account.scope {
            ConnectorScope::Shared => ConnectorScopeView::Shared,
            ConnectorScope::Agents(agents) => ConnectorScopeView::Agents {
                agents: agents.iter().map(ToString::to_string).collect(),
            },
        },
        overrides: Vec::new(),
        created_at: account.created_at.clone(),
        updated_at: account.updated_at.clone(),
    }
}

/// [`view`] for each account, with what each made for some agents takes the place of: the
/// workspace's accounts of the same plugin that [`shadows`] it.
pub(crate) async fn views(
    app: &AppState,
    ctx: &TenantCtx,
    accounts: &[ConnectorAccount],
) -> Result<Vec<ConnectorAccountView>, Refusal> {
    let mut shared: HashMap<&str, Vec<ConnectorAccount>> = HashMap::new();
    let mut out = Vec::with_capacity(accounts.len());
    for account in accounts {
        let mut item = view(account);
        if matches!(account.scope, ConnectorScope::Agents(_)) {
            if !shared.contains_key(account.plugin.as_str()) {
                let all = app
                    .db
                    .plugin_connector_accounts(ctx, &account.plugin)
                    .await
                    .map_err(|e| failure(&e))?;
                shared.insert(
                    &account.plugin,
                    all.into_iter()
                        .filter(|a| a.scope == ConnectorScope::Shared)
                        .collect(),
                );
            }
            let mine = scoped(account).account;
            item.overrides = shared[account.plugin.as_str()]
                .iter()
                .filter(|other| shadows(&mine, &scoped(other).account))
                .map(|other| other.id.to_string())
                .collect();
        }
        out.push(item);
    }
    Ok(out)
}

/// [`views`] for one account.
pub(crate) async fn view_of(
    app: &AppState,
    ctx: &TenantCtx,
    account: &ConnectorAccount,
) -> Result<ConnectorAccountView, Refusal> {
    let mut all = views(app, ctx, std::slice::from_ref(account)).await?;
    all.pop().ok_or_else(|| not_found("connector account"))
}

/// `GET /v1/connector-accounts`: every account of the home.
pub(crate) async fn list(
    State(app): State<AppState>,
    principal: Principal,
    Query(query): Query<ListQuery>,
) -> Result<Json<ConnectorAccountsPage>, Refusal> {
    require_owner(&principal)?;
    let after = cursor(query.cursor.as_deref())?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let page = app
        .db
        .list_connector_accounts(&ctx, after, query.limit.unwrap_or(DEFAULT_PAGE))
        .await
        .map_err(|e| failure(&e))?;
    Ok(Json(ConnectorAccountsPage {
        items: views(&app, &ctx, &page.items).await?,
        next_cursor: page.next.map(|n| n.to_string()),
    }))
}

/// `GET /v1/connector-accounts/{id}`.
pub(crate) async fn get(
    State(app): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
) -> Result<Json<ConnectorAccountView>, Refusal> {
    require_owner(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let account = app
        .db
        .connector_account(&ctx, &ConnectorAccountId::new(id))
        .await
        .map_err(|e| failure(&e))?
        .ok_or_else(|| not_found("connector account"))?;
    Ok(Json(view_of(&app, &ctx, &account).await?))
}

/// The scope a request names, as the store keeps it.
pub(crate) fn scope_of(scope: Option<ConnectorScopeView>) -> ConnectorScope {
    match scope.unwrap_or(ConnectorScopeView::Shared) {
        ConnectorScopeView::Shared => ConnectorScope::Shared,
        ConnectorScopeView::Agents { agents } => {
            ConnectorScope::Agents(agents.into_iter().map(AgentId::new).collect())
        }
    }
}

/// What the plugin of `account` makes of the settings a person sent, and the agents they name,
/// which must be agents of the home that the account reaches. The settings themselves are the
/// plugin's: nothing here reads inside them.
async fn changed_settings(
    app: &AppState,
    ctx: &TenantCtx,
    account: &ConnectorAccount,
    patch: &serde_json::Value,
) -> Result<(), Refusal> {
    let plugin = plugin_of(app, account)?;
    let settings = plugin
        .account_settings(&account.config, patch)
        .map_err(|error| settings_refusal(&error))?;
    for agent in &settings.agents {
        agent_of(app, ctx, account, agent.as_str()).await?;
    }
    Ok(())
}

fn plugin_of<'a>(
    app: &'a AppState,
    account: &ConnectorAccount,
) -> Result<&'a std::sync::Arc<dyn jian_plugin_api::Plugin>, Refusal> {
    app.plugins.plugin(&account.plugin).ok_or_else(|| {
        refuse(
            StatusCode::BAD_REQUEST,
            "invalid_input",
            "no plugin of this build runs this account",
        )
    })
}

fn settings_refusal(error: &PluginError) -> Refusal {
    let why = match error {
        PluginError::Unsupported => "this account has no settings to change".to_owned(),
        other => other.to_string(),
    };
    refuse(StatusCode::BAD_REQUEST, "invalid_input", &why)
}

/// `PATCH /v1/connector-accounts/{id}`: rename it, change its scope, or change its settings,
/// which only its plugin reads. 404 for an agent the home does not have; 400 for one the account
/// does not reach or a setting the plugin refuses.
pub(crate) async fn update(
    State(app): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
    Json(body): Json<UpdateConnectorAccountRequest>,
) -> Result<Json<ConnectorAccountView>, Refusal> {
    require_owner(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let id = ConnectorAccountId::new(id);
    let current = app
        .db
        .connector_account(&ctx, &id)
        .await
        .map_err(|e| failure(&e))?
        .ok_or_else(|| not_found("connector account"))?;
    // Checked before anything changes, so a refused setting leaves the rename undone too.
    if let Some(settings) = &body.settings {
        changed_settings(&app, &ctx, &current, settings).await?;
    }
    let patch = ConnectorAccountPatch {
        name: body.name,
        scope: body.scope.map(|scope| scope_of(Some(scope))),
        unique_name: app.plugins.unique_names(&current.plugin),
    };
    let mut account = app
        .db
        .update_connector_account(&ctx, &id, &patch)
        .await
        .map_err(|e| failure(&e))?
        .ok_or_else(|| not_found("connector account"))?;
    if let Some(settings) = &body.settings {
        // Read again under the row's lock, so two changes at once take turns.
        let plugin = plugin_of(&app, &account)?;
        account = app
            .db
            .change_connector_config(&ctx, &id, |current| {
                plugin
                    .account_settings(current, settings)
                    .map(|made| made.config)
            })
            .await
            .map_err(|e| failure(&e))?
            .ok_or_else(|| not_found("connector account"))?
            .map_err(|error| settings_refusal(&error))?;
    }
    Ok(Json(view_of(&app, &ctx, &account).await?))
}

/// `DELETE /v1/connector-accounts/{id}`. Its secret goes with it.
pub(crate) async fn delete(
    State(app): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
) -> Result<StatusCode, Refusal> {
    require_owner(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let gone = app
        .db
        .delete_connector_account(&ctx, &ConnectorAccountId::new(id))
        .await
        .map_err(|e| failure(&e))?;
    if gone {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(not_found("connector account"))
    }
}
