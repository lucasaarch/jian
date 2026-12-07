//! Adding an account by typing its settings: `POST /v1/plugins/{plugin}/accounts`.
//!
//! For a service that needs no sign-in (an address and a key, a command and its variables). What
//! the settings are, and which are credentials, is the plugin's to say ([`Plugin::new_account`]);
//! the gateway stores the account, puts the secret in the vault and never returns it.
//!
//! The account is tried before it is kept: one the plugin cannot get ready is removed again and
//! the person is told why, in the answer to the request that made it. A service that signs in
//! with its own page is connected through the generic `POST /v1/plugins/{plugin}/connect`.

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use jian_plugin_api::PluginError;
use jian_protocol::connectors::{ConnectorAccountView, CreatePluginAccountRequest};
use jian_store::secrets::Secret;
use jian_store::{MAX_CONNECTOR_NAME_CHARS, NewConnectorAccount};

use crate::AppState;
use crate::connectors::accounts::{scope_of, view_of};
use crate::http::auth::Principal;
use crate::http::shared::failure;
use crate::http::{Refusal, refuse, require_owner, tenant_ctx};

fn bad(code: &str, why: &str) -> Refusal {
    refuse(StatusCode::BAD_REQUEST, code, why)
}

/// `POST /v1/plugins/{plugin}/accounts`: the owner adds an account, tried before it is kept. 404
/// for a plugin this build does not carry; 400 with the reason when it cannot be made or does not
/// answer.
pub(crate) async fn create(
    State(app): State<AppState>,
    principal: Principal,
    Path(plugin_id): Path<String>,
    Json(body): Json<CreatePluginAccountRequest>,
) -> Result<(StatusCode, Json<ConnectorAccountView>), Refusal> {
    require_owner(&principal)?;
    let plugin = app
        .plugins
        .plugin(&plugin_id)
        .ok_or_else(|| crate::http::not_found("plugin"))?;
    let scope = scope_of(Some(plugin.as_ref()), body.scope)?;
    let name = body.name.trim().to_owned();
    if name.is_empty() || name.chars().count() > MAX_CONNECTOR_NAME_CHARS {
        return Err(bad("invalid_input", "an account needs a name"));
    }
    let made = plugin
        .new_account(&name, &body.settings)
        .map_err(|error| match error {
            PluginError::Unsupported => bad("unsupported", "this plugin cannot be added this way"),
            other => bad("invalid_input", &other.to_string()),
        })?;
    if !plugin.kinds().contains(&made.kind.as_str()) {
        return Err(bad("unsupported", "this plugin cannot be added this way"));
    }
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let secret = made.secret.map(|secret| Secret::new(secret.expose()));
    let account = app
        .db
        .create_connector_account(
            &ctx,
            &NewConnectorAccount {
                unique_name: plugin.unique_account_names(),
                plugin: plugin.id().to_owned(),
                kind: made.kind,
                name,
                scope,
                config: made.config,
            },
            secret.as_ref(),
        )
        .await
        .map_err(|e| failure(&e))?;
    if let Err(why) = app.plugins.probe(&app.db, &ctx, &account).await {
        // Not kept: an account that never worked would sit in the list until someone noticed.
        app.db
            .delete_connector_account(&ctx, &account.id)
            .await
            .map_err(|e| failure(&e))?;
        return Err(bad("account_unreachable", &why));
    }
    let created = view_of(&app, &ctx, &account).await?;
    Ok((StatusCode::CREATED, Json(created)))
}
