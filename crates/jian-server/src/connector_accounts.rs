//! Connector accounts: `/v1/connector-accounts*`.
//!
//! Whoever is signed in to the home sees and changes every account; one that does not exist is a
//! 404. A body carries neither the secret nor the plugin's settings.
//! Accounts are made by a plugin's own flow (`POST /v1/mcp-servers`, a sign-in), not by a
//! generic route here: what an account needs to be made, and tried, is the plugin's to say.

use std::collections::HashMap;

use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use jian_plugin_api::shadows;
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
use crate::plugins::scoped;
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

/// The `reviewAgent` a person set (`None` to stop reviews), when `settings` is that and nothing
/// else. The agent must be one the home has and the account reaches.
async fn review_agent(
    app: &AppState,
    ctx: &TenantCtx,
    account: &ConnectorAccount,
    settings: &serde_json::Value,
) -> Result<Option<String>, Refusal> {
    let only_review_agent = settings
        .as_object()
        .is_some_and(|map| map.len() == 1 && map.contains_key("reviewAgent"));
    if !only_review_agent {
        return Err(refuse(
            StatusCode::BAD_REQUEST,
            "invalid_input",
            "the only setting that can be changed is reviewAgent",
        ));
    }
    let Some(agent) = settings["reviewAgent"].as_str().filter(|id| !id.is_empty()) else {
        return Ok(None);
    };
    agent_of(app, ctx, account, agent).await?;
    Ok(Some(agent.to_owned()))
}

/// `PATCH /v1/connector-accounts/{id}`: rename it, change its scope, or change who reviews (the
/// `reviewAgent` setting, `null` to stop). 404 for an agent the home does not have; 400 for one
/// the account does not reach.
pub(crate) async fn update(
    State(app): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
    Json(body): Json<UpdateConnectorAccountRequest>,
) -> Result<Json<ConnectorAccountView>, Refusal> {
    require_owner(&principal)?;
    let patch = ConnectorAccountPatch {
        name: body.name,
        scope: body.scope.map(|scope| scope_of(Some(scope))),
    };
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let id = ConnectorAccountId::new(id);
    // Checked before anything changes, so a refused setting leaves the rename undone too.
    let reviewer = match &body.settings {
        Some(settings) => {
            let account = app
                .db
                .connector_account(&ctx, &id)
                .await
                .map_err(|e| failure(&e))?
                .ok_or_else(|| not_found("connector account"))?;
            Some(review_agent(&app, &ctx, &account, settings).await?)
        }
        None => None,
    };
    let mut account = app
        .db
        .update_connector_account(&ctx, &id, &patch)
        .await
        .map_err(|e| failure(&e))?
        .ok_or_else(|| not_found("connector account"))?;
    if let Some(reviewer) = reviewer {
        let mut config = account.config.clone();
        match (reviewer, config.as_object_mut()) {
            (Some(agent), Some(map)) => {
                map.insert("reviewAgent".to_owned(), agent.into());
            }
            (None, Some(map)) => {
                map.remove("reviewAgent");
            }
            (_, None) => {}
        }
        account = app
            .db
            .set_connector_config(&ctx, &id, &config)
            .await
            .map_err(|e| failure(&e))?
            .ok_or_else(|| not_found("connector account"))?;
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
