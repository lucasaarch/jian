//! Plugins: the JSON bodies of `GET /v1/plugins` and of the accounts of one plugin,
//! `GET`/`PUT /v1/plugins/{plugin}/accounts`.
//!
//! A plugin works for the whole workspace once it is connected: every agent has its tools. What is
//! connected is a connector account of the plugin, listed and removed through
//! `/v1/connector-accounts` like any other; these types say what plugins this gateway carries,
//! what a person fills in to connect one, and how an account is reached and whether it works.
//! No secret ever comes back.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::connectors::ConnectorAccountView;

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

/// One thing a person fills in to connect a plugin, as the plugin declares it. The answers go to
/// `POST /v1/plugins/{plugin}/connect` as `settings`, keyed by `key`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct ConnectFieldView {
    /// The key of the answer in `settings`.
    pub key: String,
    /// What the person reads beside the field.
    pub label: String,
    /// A credential: drawn hidden, and never shown again once kept.
    pub secret: bool,
    /// The person may leave it empty.
    pub optional: bool,
    /// A sentence of help under the field.
    pub help: String,
    /// Where the person can get what the field asks for.
    pub help_url: Option<String>,
}

/// A plugin this gateway carries.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct PluginView {
    /// The id its connector accounts name it by.
    pub id: String,
    /// What people call it.
    pub name: String,
    /// What it gives the agents, in a sentence.
    pub description: String,
    /// The tools every agent has once it is connected.
    pub tools: Vec<PluginToolView>,
    /// Guidance served by this plugin, shown on its detail page.
    pub skills: Vec<OfficialPluginSkillView>,
    /// What a person fills in to connect it; empty when it connects some other way.
    pub connect_fields: Vec<ConnectFieldView>,
    /// How a person connects it.
    pub connect_mode: PluginConnectModeView,
}

/// A skill that belongs to an official plugin.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct OfficialPluginSkillView {
    /// Stable name within the plugin.
    pub name: String,
    /// Human-readable title shown on the plugin page.
    pub display_name: String,
    /// When the agent should use this guidance.
    pub description: String,
    /// Tool names or trailing-`*` prefixes this skill requires.
    pub requires_tools: Vec<String>,
    /// Markdown instructions served by the plugin.
    pub instructions: String,
}

/// How a person connects a plugin.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub enum PluginConnectModeView {
    /// They fill in `connectFields` and the account is made at once (start, then finish).
    Fields,
    /// `POST …/connect` answers an `openUrl` to open in the browser; the person approves there
    /// and the gateway finishes by itself when the browser comes back, so the screen waits for
    /// the account to appear in `GET /v1/connector-accounts` and never calls `…/connect/finish`.
    Browser,
}

/// What `GET /v1/plugins` answers.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct PluginsList {
    /// The plugins, in the order they are shown.
    pub items: Vec<PluginView>,
}

/// What the gateway knows of whether an account works, without asking its service again.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub enum AccountStatusView {
    /// Its tools were read, and `toolCount` says how many.
    Connected,
    /// Not read yet: the gateway is asking, so ask the list again in a moment.
    Checking,
    /// It waits for its person to sign in.
    NeedsSignIn,
    /// The last attempt failed; `problem` says why.
    Failed,
}

/// An account as its plugin's settings screen shows it: the account, how it is reached (never a
/// secret) and whether it works.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct PluginAccountView {
    /// The account.
    #[serde(flatten)]
    pub account: ConnectorAccountView,
    /// How it is reached, in the plugin's own words; the gateway passes it on untouched.
    #[ts(type = "unknown")]
    pub details: serde_json::Value,
    /// Whether it works, as far as is known.
    pub status: AccountStatusView,
    /// How many tools it offers, when `status` is `connected`.
    pub tool_count: Option<u32>,
    /// Why it failed, when `status` is `failed`.
    pub problem: Option<String>,
}

/// `GET /v1/plugins/{plugin}/accounts`: the plugin's accounts.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct PluginAccountsList {
    /// The accounts, oldest first.
    pub items: Vec<PluginAccountView>,
}

/// `PUT /v1/plugins/{plugin}/accounts/{id}`: change an account. The plugin reads `settings` as it
/// does when the account is added, and says which of its credentials a blank one keeps. The
/// account is tried again, and what was there stays when that fails.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct UpdatePluginAccountRequest {
    /// What it is called.
    pub name: String,
    /// The plugin's own settings, as the plugin reads them.
    #[ts(type = "unknown")]
    pub settings: serde_json::Value,
}
