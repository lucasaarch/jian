//! Plugins: the JSON bodies of `GET /v1/plugins` and `POST /v1/plugins/github`.
//!
//! A plugin works for the whole workspace: once it is connected, every agent has its tools, and
//! no agent switches it off. What is connected is a connector account of the plugin, listed and
//! removed through `/v1/connector-accounts` like any other; these routes only say what plugins
//! this gateway offers and connect the one that needs a secret. No secret ever comes back.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// One tool a plugin gives the agents.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct PluginToolView {
    /// The plugin's name for it.
    pub name: String,
    /// What the model reads of it.
    pub description: String,
    /// It only reads: it changes nothing at the service.
    pub read_only: bool,
}

/// A plugin this gateway offers.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct PluginView {
    /// The id its connector accounts name it by (`github`).
    pub id: String,
    /// What people call it.
    pub name: String,
    /// What it gives the agents, in a sentence.
    pub description: String,
    /// The tools every agent has once it is connected.
    pub tools: Vec<PluginToolView>,
}

/// What `GET /v1/plugins` answers.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct PluginsList {
    /// The plugins, in the order they are shown.
    pub items: Vec<PluginView>,
}

/// `POST /v1/plugins/github`: connect GitHub with a personal access token. GitHub is asked who
/// the token belongs to before anything is kept; the token goes to the vault and never comes back.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct ConnectGithubRequest {
    /// The token, as GitHub shows it once.
    pub token: String,
    /// A GitHub Enterprise API address. GitHub's own when left out.
    #[serde(default)]
    pub api_base: Option<String>,
}
