//! Plugins from other coding agents' marketplaces: `/v1/plugin-marketplaces*`,
//! `/v1/plugin-installs*` and `/v1/agents/{id}/plugin-skills*`. The owner's only.
//!
//! A marketplace is a GitHub repository, read through the Jian Cloud ([`cloud`]) with the active
//! Cloud session; the gateway never calls GitHub. A self-hosted owner token cannot use these
//! routes; MCP servers added by hand work as before.
//!
//! An install keeps the plugin's bundle pinned to the commit it was read at: its skills (offered
//! to every bot as `<plugin>:<skill>` unless switched off for one) and its remote MCP servers, each
//! a shared `mcp` connector account linked to the install, with its secrets in the vault, written
//! in one transaction. Removing a marketplace keeps what was installed from it: those plugins
//! keep working and can no longer be updated.

mod catalog;
pub(crate) mod cloud;
mod installs;
mod servers;
mod updates;
mod views;

use axum::extract::DefaultBodyLimit;
use axum::http::{HeaderMap, StatusCode};
use axum::{Router, routing};
use jian_plugin_formats::CloudErrorCode;
use jian_store::{TokenHash, TokenKind};

use crate::AppState;
use crate::http::auth::Principal;
use crate::http::{MAX_SMALL_BODY, Refusal, refuse};
use cloud::CloudFailure;

/// A failed read through the Cloud, as the caller is told.
fn cloud_refusal(failure: &CloudFailure) -> Refusal {
    let message = failure.to_string();
    let (status, code) = match failure {
        CloudFailure::Said { code, .. } => match code {
            CloudErrorCode::RateLimited => (StatusCode::TOO_MANY_REQUESTS, "rate_limited"),
            CloudErrorCode::NotFound => (StatusCode::NOT_FOUND, "not_found"),
            CloudErrorCode::Invalid => (StatusCode::UNPROCESSABLE_ENTITY, "invalid_plugin"),
            CloudErrorCode::Unauthorized => (StatusCode::UNAUTHORIZED, "cloud_session_expired"),
            CloudErrorCode::Upstream => (StatusCode::BAD_GATEWAY, "upstream"),
        },
        CloudFailure::Unreachable(_) => (StatusCode::BAD_GATEWAY, "cloud_unreachable"),
        CloudFailure::Invalid(_) => (StatusCode::BAD_GATEWAY, "invalid_plugin"),
    };
    refuse(status, code, &message)
}

pub(crate) fn cloud_session_token(
    principal: &Principal,
    headers: &HeaderMap,
) -> Result<String, Refusal> {
    if principal.kind != TokenKind::Session {
        return Err(refuse(
            StatusCode::FORBIDDEN,
            "cloud_account_required",
            "sign in to a Jian Cloud account to use marketplaces",
        ));
    }
    let token = crate::http::auth::bearer(headers).ok_or_else(|| {
        refuse(
            StatusCode::UNAUTHORIZED,
            "unauthorized",
            "sign in to Jian Cloud to use marketplaces",
        )
    })?;
    if TokenHash::of(token) != principal.token {
        return Err(refuse(
            StatusCode::UNAUTHORIZED,
            "unauthorized",
            "sign in to Jian Cloud to use marketplaces",
        ));
    }
    Ok(token.to_owned())
}

pub(crate) async fn verify_cloud_session(
    app: &AppState,
    principal: &Principal,
    headers: &HeaderMap,
) -> Result<String, Refusal> {
    let token = cloud_session_token(principal, headers)?;
    cloud::Cloud(&app.settings.cloud)
        .authorize(&token)
        .await
        .map_err(|failure| cloud_refusal(&failure))?;
    Ok(token)
}

/// The routes of marketplaces, installs and the bots' plugin skills.
pub(crate) fn routes() -> Router<AppState> {
    Router::new()
        .route(
            "/v1/plugin-marketplaces",
            routing::get(catalog::list).post(catalog::add),
        )
        .route(
            "/v1/plugin-marketplaces/{id}",
            routing::delete(catalog::remove),
        )
        .route(
            "/v1/plugin-marketplaces/{id}/refresh",
            routing::post(catalog::refresh),
        )
        .route(
            "/v1/plugin-marketplaces/{id}/plugins/{name}",
            routing::get(catalog::preview),
        )
        .route(
            "/v1/plugin-marketplaces/{id}/plugins/{name}/install",
            routing::post(installs::install),
        )
        .route("/v1/plugin-installs", routing::get(installs::list))
        .route(
            "/v1/plugin-installs/{id}/machines/{machine}",
            routing::post(installs::download),
        )
        .route(
            "/v1/plugin-installs/{id}",
            routing::get(installs::get).delete(installs::uninstall),
        )
        .route(
            "/v1/plugin-installs/{id}/update",
            routing::get(updates::preview).post(updates::apply),
        )
        .route(
            "/v1/agents/{id}/plugin-skills",
            routing::get(installs::agent_list),
        )
        .route(
            "/v1/agents/{id}/plugin-skills/{install}/{skill}",
            routing::put(installs::agent_set),
        )
        .layer(DefaultBodyLimit::max(MAX_SMALL_BODY))
}
