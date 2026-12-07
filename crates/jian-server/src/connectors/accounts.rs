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
use jian_plugin_api::{Plugin, PluginError, shadows};
use jian_protocol::connectors::{
    ConnectorAccountStateView, ConnectorAccountView, ConnectorAccountsPage, ConnectorScopeView,
    UpdateConnectorAccountRequest,
};
use jian_store::{
    AgentId, ConnectorAccount, ConnectorAccountId, ConnectorAccountPatch, ConnectorAccountState,
    ConnectorScope, SettingsRefusal, TenantCtx,
};
use serde::Deserialize;

use crate::AppState;
use crate::connectors::bindings::unbind_removed;
use crate::connectors::plugin_tools::scoped;
use crate::http::auth::Principal;
use crate::http::shared::{DEFAULT_PAGE, cursor, failure};
use crate::http::{Refusal, not_found, refuse, require_owner, tenant_ctx};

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
        state: match account.state {
            ConnectorAccountState::Active => ConnectorAccountStateView::Active,
            ConnectorAccountState::Suspended => ConnectorAccountStateView::Suspended,
        },
        created_at: account.created_at.clone(),
        updated_at: account.updated_at.clone(),
    }
}

/// [`view`] for each account, with what each made for some agents takes the place of: the
/// tenant's accounts of the same plugin that [`shadows`] it.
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

/// The requested scope, with workspace-only accounts rejected before any settings are changed.
pub(crate) fn scope_of(
    plugin: Option<&dyn Plugin>,
    scope: Option<ConnectorScopeView>,
) -> Result<ConnectorScope, Refusal> {
    match scope.unwrap_or(ConnectorScopeView::Shared) {
        ConnectorScopeView::Shared => Ok(ConnectorScope::Shared),
        ConnectorScopeView::Agents { .. }
            if plugin.is_some_and(|plugin| !plugin.supports_scoped_accounts()) =>
        {
            Err(refuse(
                StatusCode::BAD_REQUEST,
                "invalid_input",
                "this plugin's accounts belong to the workspace",
            ))
        }
        ConnectorScopeView::Agents { agents } => Ok(ConnectorScope::Agents(
            agents.into_iter().map(AgentId::new).collect(),
        )),
    }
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
/// which only its plugin reads. One transaction: a setting the plugin refuses leaves the rename
/// undone too. 404 for an agent the home does not have; 400 for one the account does not reach
/// or a setting the plugin refuses.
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
    let plugin = app.plugins.plugin(&current.plugin);
    let patch = ConnectorAccountPatch {
        name: body.name,
        scope: body
            .scope
            .map(|scope| scope_of(plugin.map(AsRef::as_ref), Some(scope)))
            .transpose()?,
        unique_name: plugin.map(|plugin| plugin.unique_account_names()),
    };
    let settings = match &body.settings {
        Some(patch) => {
            let plugin = plugin_of(&app, &current)?;
            Some(move |config: &serde_json::Value| {
                plugin.account_settings(config, patch).map(|made| {
                    let agents = made
                        .agents
                        .iter()
                        .map(|a| AgentId::new(a.as_str()))
                        .collect();
                    (made.config, agents)
                })
            })
        }
        None => None,
    };
    let account = app
        .db
        .update_connector_account_with(&ctx, &id, &patch, settings)
        .await
        .map_err(|e| failure(&e))?
        .ok_or_else(|| not_found("connector account"))?
        .map_err(|refusal| match refusal {
            SettingsRefusal::Refused(error) => settings_refusal(&error),
            SettingsRefusal::NoSuchAgent(_) => not_found("agent"),
            SettingsRefusal::AgentNotReached(_) => refuse(
                StatusCode::BAD_REQUEST,
                "agent_not_reached",
                "that agent does not reach this account",
            ),
        })?;
    Ok(Json(view_of(&app, &ctx, &account).await?))
}

/// `DELETE /v1/connector-accounts/{id}`. Its secret goes with it, and its binding at the relay
/// when it had one ([`unbind_removed`], best effort).
pub(crate) async fn delete(
    State(app): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
) -> Result<StatusCode, Refusal> {
    require_owner(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let id = ConnectorAccountId::new(id);
    let account = app
        .db
        .connector_account(&ctx, &id)
        .await
        .map_err(|e| failure(&e))?
        .ok_or_else(|| not_found("connector account"))?;
    let gone = app
        .db
        .delete_connector_account(&ctx, &id)
        .await
        .map_err(|e| failure(&e))?;
    if !gone {
        return Err(not_found("connector account"));
    }
    unbind_removed(&app, &ctx, &account).await;
    Ok(StatusCode::NO_CONTENT)
}
