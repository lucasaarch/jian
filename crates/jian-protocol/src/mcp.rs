//! MCP servers: the JSON body of `POST /v1/mcp-servers`.
//!
//! The answer is a [`ConnectorAccountView`](crate::connectors::ConnectorAccountView): a server is
//! a connector account of the `mcp` plugin, so it is listed, renamed, re-scoped and deleted
//! through `/v1/connector-accounts`.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::connectors::{ConnectorAccountView, ConnectorScopeView};

/// How a server is reached.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "lowercase")]
pub enum McpTransportView {
    /// Streamable HTTP, to an address.
    Http,
    /// A program run on the gateway's machine. Only in a self-hosted gateway.
    Stdio,
}

/// `POST /v1/mcp-servers`: add a server. It is tried before it is kept: one that cannot be reached
/// or listed is refused with the reason.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct CreateMcpServerRequest {
    /// What it is called; the agent sees its tools under this name.
    pub name: String,
    /// How it is reached.
    pub transport: McpTransportView,
    /// Which agents reach it. Every agent when left out.
    #[serde(default)]
    pub scope: Option<ConnectorScopeView>,
    /// The address, for HTTP.
    #[serde(default)]
    pub url: Option<String>,
    /// Headers to send, such as `Authorization`. Kept in the vault, never shown again.
    #[serde(default)]
    pub headers: BTreeMap<String, String>,
    /// The program, for a command server.
    #[serde(default)]
    pub command: Option<String>,
    /// Its arguments.
    #[serde(default)]
    pub args: Vec<String>,
    /// Environment variables for the program. Kept in the vault, never shown again.
    #[serde(default)]
    pub env: BTreeMap<String, String>,
    /// The server signs people in with OAuth, instead of headers. The account is made without
    /// trying the server, since it cannot answer before someone signs in: sign in through
    /// `POST /v1/mcp-servers/{id}/login`.
    #[serde(default)]
    pub oauth: bool,
    /// A client id registered by hand, for a server whose authorization server cannot register
    /// one by itself. Only with `oauth`.
    #[serde(default)]
    pub oauth_client_id: Option<String>,
}

/// How an HTTP server is told who is calling.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "lowercase")]
pub enum McpAuthView {
    /// Nothing.
    None,
    /// Headers, whose values are kept in the vault.
    Headers,
    /// OAuth: the person signs in on the server's own page.
    Oauth,
}

/// What the gateway knows of whether a server works, without asking it again.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub enum McpStatusView {
    /// Its tools were read, and `toolCount` says how many.
    Connected,
    /// Not read yet: the gateway is asking it, so ask the list again in a moment.
    Checking,
    /// It signs in with OAuth and nobody has.
    NeedsSignIn,
    /// The last attempt failed; `problem` says why.
    Failed,
}

/// A server as the settings list shows it: the account, how it is reached (never a secret) and
/// whether it works.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct McpServerView {
    /// The account.
    #[serde(flatten)]
    pub account: ConnectorAccountView,
    /// How it is reached.
    pub transport: McpTransportView,
    /// The address, for HTTP.
    pub url: Option<String>,
    /// The program, for a command server.
    pub command: Option<String>,
    /// Its arguments.
    pub args: Vec<String>,
    /// How an HTTP server is told who is calling.
    pub auth: McpAuthView,
    /// The names of the headers that are set; their values are never sent back.
    pub headers: Vec<String>,
    /// The names of the environment variables that are set; their values are never sent back.
    pub env: Vec<String>,
    /// The client id registered by hand, if any.
    pub oauth_client_id: Option<String>,
    /// Whether it works, as far as is known.
    pub status: McpStatusView,
    /// How many tools it offers, when `status` is `connected`.
    pub tool_count: Option<u32>,
    /// Why it failed, when `status` is `failed`.
    pub problem: Option<String>,
}

/// `GET /v1/mcp-servers`: the servers the caller sees.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct McpServersList {
    /// The servers, oldest first.
    pub items: Vec<McpServerView>,
}

/// `PUT /v1/mcp-servers/{id}`: change how a server is reached. Everything is written out, as
/// when adding, except that a header or variable whose value is `null` keeps the value it has;
/// one left out is removed. The server is tried again, and what was there stays when it fails.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct UpdateMcpServerRequest {
    /// What it is called.
    pub name: String,
    /// The address, for HTTP.
    #[serde(default)]
    pub url: Option<String>,
    /// Headers by name; `null` keeps the saved value.
    #[serde(default)]
    pub headers: BTreeMap<String, Option<String>>,
    /// The program, for a command server.
    #[serde(default)]
    pub command: Option<String>,
    /// Its arguments.
    #[serde(default)]
    pub args: Vec<String>,
    /// Environment variables by name; `null` keeps the saved value.
    #[serde(default)]
    pub env: BTreeMap<String, Option<String>>,
    /// Sign in with OAuth, instead of headers. A server that was signed in stays so.
    #[serde(default)]
    pub oauth: bool,
    /// A client id registered by hand. Only with `oauth`.
    #[serde(default)]
    pub oauth_client_id: Option<String>,
}

/// `POST /v1/mcp-servers/{id}/login`: start signing in to an OAuth server.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct StartMcpLoginRequest {
    /// Where the authorization server sends the person back to, with `code` and `state`: a page
    /// of the panel, which then calls `POST /v1/mcp-servers/{id}/login/finish`.
    pub redirect_uri: String,
}

/// The answer to [`StartMcpLoginRequest`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct McpLoginStart {
    /// The address to open, where the person approves.
    pub authorization_url: String,
}

/// `POST /v1/mcp-servers/{id}/login/finish`: what the authorization server sent back.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct FinishMcpLoginRequest {
    /// The authorization code.
    pub code: String,
    /// The `state` from the address the person came back to; it must be the one the login made.
    pub state: String,
}

/// A server an agent reaches, with what the agent chose about it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct AgentMcpServerView {
    /// The server: the workspace's, or one made for this agent.
    #[serde(flatten)]
    pub server: ConnectorAccountView,
    /// The agent is offered it. A server nobody switched is on.
    pub enabled: bool,
    /// The tool names the agent may have from it; `null` is every one.
    pub tools: Option<Vec<String>>,
    /// For a workspace server: the id of the agent's own server that takes its place for the agent
    /// (same name, switched on). `null` otherwise.
    pub replaced_by: Option<String>,
}

/// `GET /v1/agents/{id}/mcp-servers`: the workspace's servers and the agent's own.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct AgentMcpServersList {
    /// The servers, oldest first.
    pub items: Vec<AgentMcpServerView>,
}

/// `PUT /v1/agents/{id}/mcp-servers/{account}`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct SetAgentMcpServerRequest {
    /// Offer the server to the agent or not.
    pub enabled: bool,
}

/// `PUT /v1/agents/{id}/mcp-servers/{account}/tools`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct SetAgentMcpToolsRequest {
    /// The tool names the agent may have; `null` or left out is every one.
    #[serde(default)]
    pub tools: Option<Vec<String>>,
}

/// A tool a server offers.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct McpToolView {
    /// The server's name for it, which a choice lists.
    pub name: String,
    /// What the model reads of it.
    pub description: String,
}

/// `GET /v1/agents/{id}/mcp-servers/{account}/tools`: what the server offers.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct McpToolsList {
    /// The tools.
    pub items: Vec<McpToolView>,
}
