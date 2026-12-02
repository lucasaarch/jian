//! Workspace plugins: `GET /v1/plugins` and `POST /v1/plugins/github`.
//!
//! A plugin here is a connector account that is shared by every agent: connecting it gives all of
//! them its tools, and there is no per-agent switch (that is what MCP servers are for). Only the
//! `github` plugin is offered. Disconnecting is `DELETE /v1/connector-accounts/{id}`, which also
//! wipes the token from the vault.
//!
//! GitHub connects with a personal access token, so a desktop owner needs no App to register and
//! no public address for a webhook. GitHub is asked whose the token is before anything is kept,
//! so a wrong or expired token is told to the person who pasted it and never stored.

use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use jian_plugin_github::account::{build_token, login_of, whoami};
use jian_plugin_github::{GITHUB_ID, KIND_TOKEN};
use jian_protocol::connectors::ConnectorAccountView;
use jian_protocol::plugins::{ConnectGithubRequest, PluginToolView, PluginView, PluginsList};
use jian_store::{ConnectorScope, NewConnectorAccount};

use crate::AppState;
use crate::auth::Principal;
use crate::connector_accounts::view;
use crate::http::{Refusal, refuse, require_admin, tenant_ctx};
use crate::workspace::{failure, viewer};

/// What the plugin gives, said once for the panel.
const GITHUB_DESCRIPTION: &str = "Repositories, issues and pull requests for every agent.";

/// `GET /v1/plugins`: the plugins this gateway offers and the tools each gives.
pub(crate) async fn list(
    State(app): State<AppState>,
    principal: Principal,
) -> Result<Json<PluginsList>, Refusal> {
    viewer(&principal)?;
    let tools = app
        .plugins
        .plugin_tools(GITHUB_ID, KIND_TOKEN)
        .into_iter()
        .map(|def| PluginToolView {
            name: def.name.to_owned(),
            description: def.description,
            read_only: def.read_only,
        })
        .collect();
    Ok(Json(PluginsList {
        items: vec![PluginView {
            id: GITHUB_ID.to_owned(),
            name: "GitHub".to_owned(),
            description: GITHUB_DESCRIPTION.to_owned(),
            tools,
        }],
    }))
}

/// `POST /v1/plugins/github`: connects GitHub for the whole workspace. 400 with the reason when
/// GitHub does not accept the token; 403 for a member who is not an admin; 409 when GitHub is
/// already connected as this user, by a token or an installation.
pub(crate) async fn connect_github(
    State(app): State<AppState>,
    principal: Principal,
    Json(body): Json<ConnectGithubRequest>,
) -> Result<(StatusCode, Json<ConnectorAccountView>), Refusal> {
    let viewer = viewer(&principal)?;
    // One person's token becomes the tools of every agent, so the workspace's admin decides;
    // disconnecting is the account's creator or an admin, as for any shared account.
    require_admin(&principal, "connect a plugin for the whole workspace")?;
    let bad = |why: String| refuse(StatusCode::BAD_REQUEST, "invalid_input", &why);
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let request = whoami(&body.token, body.api_base.as_deref()).map_err(|e| bad(e.to_string()))?;
    let answer = app
        .plugins
        .fetch(request)
        .await
        .map_err(|e| bad(format!("could not reach GitHub: {e}")))?;
    let login = login_of(answer.status, &answer.body).map_err(|e| bad(e.to_string()))?;
    let taken = app
        .db
        .plugin_connector_accounts(&ctx, GITHUB_ID)
        .await
        .map_err(|e| failure(&e))?
        .into_iter()
        .find(|a| a.scope == ConnectorScope::Shared && a.name.eq_ignore_ascii_case(&login));
    if let Some(taken) = taken {
        return Err(refuse(
            StatusCode::CONFLICT,
            "conflict",
            &format!(
                "GitHub is already connected as {}; disconnect it first to connect again",
                taken.name
            ),
        ));
    }
    let (config, secret) = build_token(&login, &body.token, body.api_base.as_deref())
        .map_err(|e| bad(e.to_string()))?;
    let account = app
        .db
        .create_connector_account(
            &ctx,
            &viewer,
            &NewConnectorAccount {
                plugin: GITHUB_ID.to_owned(),
                kind: KIND_TOKEN.to_owned(),
                name: login,
                scope: ConnectorScope::Shared,
                config,
            },
            Some(&jian_store::secrets::Secret::new(secret.expose())),
        )
        .await
        .map_err(|e| failure(&e))?;
    Ok((StatusCode::CREATED, Json(view(&account, &viewer))))
}
