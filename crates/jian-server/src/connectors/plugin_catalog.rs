//! The plugins this gateway carries: `GET /v1/plugins`.
//!
//! What each is called, what it gives the agents, the tools it has and what a person fills in to
//! connect it are all the plugin's own declarations; the gateway adds none of them. A plugin
//! works for the whole workspace once connected, which the generic connect flow does
//! (`POST /v1/plugins/{plugin}/connect`); disconnecting is `DELETE /v1/connector-accounts/{id}`.

use axum::Json;
use axum::extract::State;
use jian_plugin_api::{AccountId, AccountRef, ConnectMode, Readiness};
use jian_protocol::plugins::{
    ConnectFieldView, OfficialPluginSkillView, PluginConnectModeView, PluginToolView, PluginView,
    PluginsList,
};
use jian_store::ConnectorAccount;

use crate::AppState;
use crate::connectors::plugin_tools::{Plugins, scoped};
use crate::http::auth::Principal;
use crate::http::{Refusal, require_owner};

impl Plugins {
    /// What is known of an account without asking its service: whether its plugin has what it
    /// needs ([`Readiness`]), how many tools that is, and why the last attempt failed.
    #[must_use]
    pub(crate) fn account_state(
        &self,
        account: &ConnectorAccount,
    ) -> (Readiness, usize, Option<String>) {
        let account = scoped(account).account;
        match self.plugin(&account.plugin) {
            Some(plugin) => (
                plugin.readiness(&account),
                plugin.tools(&account).len(),
                plugin.last_problem(&account),
            ),
            None => (Readiness::Missing, 0, None),
        }
    }
}

/// `GET /v1/plugins`: the plugins this gateway carries, with the tools each gives. Tools that
/// depend on the account (read from a service) are not here: they come with the account.
pub(crate) async fn list(
    State(app): State<AppState>,
    principal: Principal,
) -> Result<Json<PluginsList>, Refusal> {
    require_owner(&principal)?;
    let items = app
        .plugins
        .registry()
        .plugins()
        .map(|plugin| {
            let sample = AccountRef {
                id: AccountId::new("catalog"),
                plugin: plugin.id().to_owned(),
                kind: plugin
                    .kinds()
                    .first()
                    .copied()
                    .unwrap_or_default()
                    .to_owned(),
                name: String::new(),
                config: serde_json::Value::Null,
            };
            PluginView {
                id: plugin.id().to_owned(),
                name: plugin.name().to_owned(),
                description: plugin.description().to_owned(),
                tools: plugin
                    .tools(&sample)
                    .into_iter()
                    .map(|def| PluginToolView {
                        name: def.name.to_owned(),
                        description: def.description,
                        read_only: def.read_only,
                    })
                    .collect(),
                skills: plugin
                    .skills()
                    .iter()
                    .map(|skill| OfficialPluginSkillView {
                        name: skill.name.to_owned(),
                        display_name: skill.display_name.to_owned(),
                        description: skill.description.to_owned(),
                        requires_tools: skill
                            .requires_tools
                            .iter()
                            .map(|tool| (*tool).to_owned())
                            .collect(),
                        instructions: skill.instructions.to_owned(),
                    })
                    .collect(),
                connect_fields: plugin
                    .connect_fields()
                    .into_iter()
                    .map(|field| ConnectFieldView {
                        key: field.key.to_owned(),
                        label: field.label.to_owned(),
                        secret: field.secret,
                        optional: field.optional,
                        help: field.help.to_owned(),
                        help_url: field.help_url.map(str::to_owned),
                    })
                    .collect(),
                connect_mode: match plugin.connect_mode() {
                    ConnectMode::Fields => PluginConnectModeView::Fields,
                    ConnectMode::Browser => PluginConnectModeView::Browser,
                },
            }
        })
        .collect();
    Ok(Json(PluginsList { items }))
}
