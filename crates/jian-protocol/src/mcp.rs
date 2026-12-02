//! MCP servers: the JSON body of `POST /v1/mcp-servers`.
//!
//! A server that signs people in with OAuth is made through `POST /v1/plugins/mcp/connect`
//! instead (see [`crate::connectors::ConnectStartRequest`]).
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

/// What a person types to add a server: sent as the `settings` of
/// `POST /v1/plugins/mcp/accounts`, which tries it before it is kept and refuses one that cannot be
/// reached or listed, with the reason.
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
