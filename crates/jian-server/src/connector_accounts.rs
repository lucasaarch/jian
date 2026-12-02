//! Connector accounts: `/v1/connector-accounts*`.
//!
//! An account the caller may not see is a 404, the same as one that does not exist; one they see
//! and may not change is a 403. A body carries neither the secret nor the plugin's settings.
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
    AgentId, ConnectorAccount, ConnectorAccountId, ConnectorAccountPatch, ConnectorScope,
    TenantCtx, Viewer, can_manage_connector,
};
use serde::Deserialize;

use crate::AppState;
use crate::auth::Principal;
use crate::http::{Refusal, not_found, tenant_ctx};
use crate::plugins::scoped;
use crate::workspace::{DEFAULT_PAGE, cursor, failure, viewer};

#[derive(Deserialize)]
pub(crate) struct ListQuery {
    cursor: Option<String>,
    limit: Option<u32>,
}

pub(crate) fn view(account: &ConnectorAccount, viewer: &Viewer) -> ConnectorAccountView {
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
        created_by: account.created_by.to_string(),
        can_manage: can_manage_connector(account, viewer),
        created_at: account.created_at.clone(),
        updated_at: account.updated_at.clone(),
    }
}

/// [`view`] for each account, with what each made for some agents takes the place of: the
/// workspace's accounts of the same plugin that [`shadows`] it. Only the workspace's accounts
/// are read for that, which every member sees anyway.
pub(crate) async fn views(
    app: &AppState,
    ctx: &TenantCtx,
    accounts: &[ConnectorAccount],
    viewer: &Viewer,
) -> Result<Vec<ConnectorAccountView>, Refusal> {
    let mut shared: HashMap<&str, Vec<ConnectorAccount>> = HashMap::new();
    let mut out = Vec::with_capacity(accounts.len());
    for account in accounts {
        let mut item = view(account, viewer);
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
    viewer: &Viewer,
) -> Result<ConnectorAccountView, Refusal> {
    let mut all = views(app, ctx, std::slice::from_ref(account), viewer).await?;
    all.pop().ok_or_else(|| not_found("connector account"))
}

/// `GET /v1/connector-accounts`: an admin sees every account; a member sees the shared ones, the
/// ones they made and those of agents they see.
pub(crate) async fn list(
    State(app): State<AppState>,
    principal: Principal,
    Query(query): Query<ListQuery>,
) -> Result<Json<ConnectorAccountsPage>, Refusal> {
    let viewer = viewer(&principal)?;
    let after = cursor(query.cursor.as_deref())?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let page = app
        .db
        .list_connector_accounts(&ctx, &viewer, after, query.limit.unwrap_or(DEFAULT_PAGE))
        .await
        .map_err(|e| failure(&e))?;
    Ok(Json(ConnectorAccountsPage {
        items: views(&app, &ctx, &page.items, &viewer).await?,
        next_cursor: page.next.map(|n| n.to_string()),
    }))
}

/// `GET /v1/connector-accounts/{id}`.
pub(crate) async fn get(
    State(app): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
) -> Result<Json<ConnectorAccountView>, Refusal> {
    let viewer = viewer(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let account = app
        .db
        .connector_account(&ctx, &viewer, &ConnectorAccountId::new(id))
        .await
        .map_err(|e| failure(&e))?
        .ok_or_else(|| not_found("connector account"))?;
    Ok(Json(view_of(&app, &ctx, &account, &viewer).await?))
}

/// `PATCH /v1/connector-accounts/{id}`: rename it or change its scope. Its creator or an admin.
pub(crate) async fn update(
    State(app): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
    Json(body): Json<UpdateConnectorAccountRequest>,
) -> Result<Json<ConnectorAccountView>, Refusal> {
    let viewer = viewer(&principal)?;
    let patch = ConnectorAccountPatch {
        name: body.name,
        scope: body.scope.map(|scope| match scope {
            ConnectorScopeView::Shared => ConnectorScope::Shared,
            ConnectorScopeView::Agents { agents } => {
                ConnectorScope::Agents(agents.into_iter().map(AgentId::new).collect())
            }
        }),
    };
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let account = app
        .db
        .update_connector_account(&ctx, &viewer, &ConnectorAccountId::new(id), &patch)
        .await
        .map_err(|e| failure(&e))?
        .ok_or_else(|| not_found("connector account"))?;
    Ok(Json(view_of(&app, &ctx, &account, &viewer).await?))
}

/// `DELETE /v1/connector-accounts/{id}`: its creator or an admin. Its secret goes with it.
pub(crate) async fn delete(
    State(app): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
) -> Result<StatusCode, Refusal> {
    let viewer = viewer(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let gone = app
        .db
        .delete_connector_account(&ctx, &viewer, &ConnectorAccountId::new(id))
        .await
        .map_err(|e| failure(&e))?;
    if gone {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(not_found("connector account"))
    }
}
