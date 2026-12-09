//! What an agent reaches outside the gateway through: the plugins' accounts, how an account is
//! connected, the items of a plugin's service as threads, the tools a plugin gives a run, and the
//! webhooks a plugin receives.

pub(crate) mod accounts;
pub(crate) mod agent;
pub(crate) mod apple_mail;
pub(crate) mod bindings;
pub(crate) mod item_threads;
pub(crate) mod plugin_accounts;
pub(crate) mod plugin_catalog;
pub(crate) mod plugin_connect;
pub(crate) mod plugin_edit;
pub(crate) mod plugin_host;
pub(crate) mod plugin_items;
pub(crate) mod plugin_pages;
pub(crate) mod plugin_tools;
pub(crate) mod plugin_webhook;

use axum::extract::DefaultBodyLimit;
use axum::{Router, routing};

use crate::AppState;
use crate::http::MAX_SMALL_BODY;

/// The connectors' routes: a plugin's accounts and what it offers, and each agent's use of them.
pub(crate) fn routes() -> Router<AppState> {
    Router::new()
        .route("/v1/plugins", routing::get(plugin_catalog::list))
        .route(
            "/v1/plugins/{plugin}/accounts",
            routing::post(plugin_accounts::create).get(plugin_edit::list),
        )
        .route(
            "/v1/plugins/{plugin}/accounts/{id}",
            routing::put(plugin_edit::update),
        )
        .route(
            "/v1/plugins/{plugin}/connect",
            routing::post(plugin_connect::start),
        )
        .route(
            "/v1/plugins/{plugin}/connect/finish",
            routing::post(plugin_connect::finish),
        )
        .route(
            "/v1/plugins/{plugin}/connect/{account_ref}",
            routing::get(plugin_connect::status),
        )
        .route(
            "/v1/public/plugin-callback/{plugin}/{tenant}/{account_ref}",
            routing::get(plugin_connect::callback),
        )
        .route(
            "/v1/plugins/{plugin}/threads",
            routing::post(plugin_items::create_thread).get(plugin_items::list_threads),
        )
        .route(
            "/v1/plugins/{plugin}/actions",
            routing::get(plugin_items::list_actions),
        )
        .route(
            "/v1/plugins/{plugin}/actions/{action}",
            routing::post(plugin_items::run_action),
        )
        .route(
            "/v1/plugins/{plugin}/pages/{page}",
            routing::get(plugin_pages::get),
        )
        .route("/v1/connector-accounts", routing::get(accounts::list))
        .route(
            "/v1/connector-accounts/{id}",
            routing::get(accounts::get)
                .patch(accounts::update)
                .delete(accounts::delete),
        )
        .route("/v1/agents/{id}/connectors", routing::get(agent::list))
        .route(
            "/v1/agents/{id}/connectors/{account}",
            routing::put(agent::set),
        )
        .route(
            "/v1/agents/{id}/connectors/{account}/tools",
            routing::get(agent::tools).put(agent::set_tools),
        )
        .layer(DefaultBodyLimit::max(MAX_SMALL_BODY))
}
