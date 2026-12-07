//! Connector accounts: the JSON bodies of `/v1/connector-accounts*`.
//!
//! An account is a sign-in to a service, made for a plugin, and its scope says which agents
//! reach it. Neither its secret nor its plugin settings are ever in a body.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// Which agents reach an account.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum ConnectorScopeView {
    /// Every agent of the workspace.
    Shared,
    /// Only these agents. In a response, only those the caller may see.
    Agents {
        /// The agents' ids.
        agents: Vec<String>,
    },
}

/// One connector account, as the caller may see it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct ConnectorAccountView {
    /// The account's id.
    pub id: String,
    /// The id of the plugin that runs it.
    pub plugin: String,
    /// Its kind of sign-in for that plugin.
    pub kind: String,
    /// What it is called.
    pub name: String,
    /// Which agents reach it.
    pub scope: ConnectorScopeView,
    /// For an account made for some agents: the ids of the workspace's accounts of the same
    /// plugin and name that these agents do not get because of it. Empty otherwise.
    pub overrides: Vec<String>,
    /// Whether it works, as its service last said.
    pub state: ConnectorAccountStateView,
    /// When it was made, UTC ISO 8601.
    pub created_at: String,
    /// When it last changed, UTC ISO 8601.
    pub updated_at: String,
}

/// Whether a connector account works, as its service last said through the relay.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub enum ConnectorAccountStateView {
    /// It gives its tools and takes its events.
    Active,
    /// Its service suspended it (a GitHub App installation an owner suspended): no agent gets its
    /// tools and its events are dropped until the service lifts it.
    Suspended,
}

/// A page of accounts, oldest first; pass `nextCursor` back for the next.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct ConnectorAccountsPage {
    /// The accounts.
    pub items: Vec<ConnectorAccountView>,
    /// Where the next page starts, or `null` at the end.
    pub next_cursor: Option<String>,
}

/// `PATCH /v1/connector-accounts/{id}`: what is given changes, the rest stays.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct UpdateConnectorAccountRequest {
    /// A new name.
    #[serde(default)]
    pub name: Option<String>,
    /// A new scope, from the next run on.
    #[serde(default)]
    pub scope: Option<ConnectorScopeView>,
    /// Settings the person changes on the account itself, as its plugin reads them: the plugin
    /// says which exist and what they may hold, and refuses the rest. An agent a setting names
    /// must be one of the home that the account reaches.
    #[serde(default)]
    #[ts(type = "unknown", optional)]
    pub settings: Option<serde_json::Value>,
}

/// `POST /v1/plugins/{plugin}/accounts`: add an account by typing its settings, for a service
/// that needs no sign-in. It is tried before it is kept: one that cannot be reached is refused
/// with the reason.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct CreatePluginAccountRequest {
    /// What it is called; the agent sees its tools under this name.
    pub name: String,
    /// Which agents reach it. Every agent when left out.
    #[serde(default)]
    pub scope: Option<ConnectorScopeView>,
    /// The plugin's own settings, as the plugin reads them. Credentials in them go to the vault
    /// and never come back in a body.
    #[serde(default)]
    #[ts(type = "unknown")]
    pub settings: serde_json::Value,
}

/// `POST /v1/plugins/{plugin}/connect`: start connecting an account for a plugin.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct ConnectStartRequest {
    /// The name the person gives the account.
    pub name: String,
    /// Where the person returns to when the service is done: an address under the gateway's own
    /// public URL. Left out, the gateway's own callback page, which finishes the connect and tells
    /// the person they can close the tab; the screen then follows it with
    /// `GET /v1/plugins/{plugin}/connect/{accountRef}`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub return_to: Option<String>,
    /// Which agents reach the account once it is made. Every agent when left out. It is kept
    /// with the attempt and applied when the account is created, never after.
    #[serde(default)]
    pub scope: Option<ConnectorScopeView>,
    /// The plugin's own settings, as the plugin reads them.
    #[serde(default)]
    #[ts(type = "unknown")]
    pub settings: serde_json::Value,
}

/// The answer to starting a connect.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct ConnectStartedView {
    /// The address to open in the person's browser.
    pub open_url: String,
    /// The reference to send back to `connect/finish`.
    pub account_ref: String,
}

/// `GET /v1/plugins/{plugin}/connect/{accountRef}`: where a connect stands. A reference that is
/// unknown, another plugin's or tenant's, or past its ten minutes is a 404.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum ConnectStatusView {
    /// The person has not finished in the browser yet.
    Pending,
    /// The account was made, or signed in to again.
    Connected {
        /// The account.
        account: ConnectorAccountView,
    },
    /// It ended without an account.
    Failed {
        /// Why, in words for the person.
        message: String,
    },
}

/// `POST /v1/plugins/{plugin}/connect/finish`: the person is back.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct ConnectFinishRequest {
    /// The reference from [`ConnectStartedView::account_ref`].
    pub account_ref: String,
    /// The one-time handle the relay gave in place of a code, when a relay is involved.
    #[serde(default)]
    pub handle: Option<String>,
    /// The rest of what came back, as the plugin reads it.
    #[serde(default)]
    #[ts(type = "unknown")]
    pub params: serde_json::Value,
}

/// A connector account an agent reaches, with what the agent chose about it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct AgentConnectorView {
    /// The account: the workspace's, or one made for this agent.
    #[serde(flatten)]
    pub account: ConnectorAccountView,
    /// The agent is offered it. An account nobody switched is on.
    pub enabled: bool,
    /// The tool names the agent may have from it; `null` is every one.
    pub tools: Option<Vec<String>>,
    /// For a workspace account: the id of the agent's own account that takes its place for the agent
    /// (same name, switched on). `null` otherwise.
    pub replaced_by: Option<String>,
}

/// `GET /v1/agents/{id}/connectors`: the workspace's accounts and the agent's own; `?tools=service` keeps those whose tools come from their service.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct AgentConnectorsList {
    /// The accounts, oldest first.
    pub items: Vec<AgentConnectorView>,
}

/// `PUT /v1/agents/{id}/connectors/{account}`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct SetAgentConnectorRequest {
    /// Offer the account to the agent or not.
    pub enabled: bool,
}

/// `PUT /v1/agents/{id}/connectors/{account}/tools`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct SetAgentConnectorToolsRequest {
    /// The tool names the agent may have; `null` or left out is every one.
    #[serde(default)]
    pub tools: Option<Vec<String>>,
}

/// A tool an account offers.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct ConnectorToolView {
    /// The service's name for it, which a choice lists.
    pub name: String,
    /// What the model reads of it.
    pub description: String,
}

/// `GET /v1/agents/{id}/connectors/{account}/tools`: what the account offers.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct ConnectorToolsList {
    /// The tools.
    pub items: Vec<ConnectorToolView>,
}
