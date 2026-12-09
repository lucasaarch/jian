//! Plugins from other coding agents' marketplaces: the JSON bodies of `/v1/plugin-marketplaces*`,
//! `/v1/plugin-installs*` and `/v1/agents/{id}/plugin-skills*`.
//!
//! A marketplace is a GitHub repository the gateway reads through the Jian Cloud. A plugin of it
//! is shown as a bundle (its skills with their text, its remote MCP servers with what they ask
//! for, and what Jian does not support) before it is installed. No secret is ever in a body: a
//! value the owner fills in goes in, never comes back.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// `POST /v1/plugin-marketplaces`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct AddMarketplaceRequest {
    /// `owner/repo`, `owner/repo@ref`, or `https://github.com/owner/repo` (with an optional
    /// `/tree/<ref>`).
    pub repo: String,
}

/// One plugin a marketplace lists.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct MarketplaceEntryView {
    /// Its name in the marketplace: what the plugin's routes take.
    pub name: String,
    /// What it says it does.
    pub description: Option<String>,
    /// Its category, when the marketplace gives one.
    pub category: Option<String>,
    /// Its listing icon, when the marketplace gives a public GitHub raw URL.
    pub icon: Option<String>,
    /// Whether its files can be read (a GitHub source). Whether it brings anything Jian can use
    /// is the preview's `installable`.
    pub installable: bool,
    /// Why it cannot, when it cannot.
    pub unavailable_reason: Option<String>,
    /// The id of its install, when it is installed.
    pub install_id: Option<String>,
    /// Installed, and the marketplace now points to a different version.
    pub update_available: bool,
}

/// A marketplace the owner added.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct MarketplaceView {
    /// Its id.
    pub id: String,
    /// `owner/repo`.
    pub repo: String,
    /// The branch or tag the owner gave; `null` is the default branch.
    pub reference: Option<String>,
    /// Its own name, once read.
    pub name: Option<String>,
    /// Its name for people, when it has one.
    pub display_name: Option<String>,
    /// The commit it was last read at.
    pub commit: Option<String>,
    /// Why the last read failed; `null` after one that worked.
    pub last_error: Option<String>,
    /// When it was last read, UTC ISO 8601.
    pub fetched_at: Option<String>,
    /// Its plugins, as of the last read that worked.
    pub entries: Vec<MarketplaceEntryView>,
}

/// `GET /v1/plugin-marketplaces`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct MarketplacesList {
    /// Whether marketplace reads are available to this Jian Cloud session. Self-hosted owner
    /// tokens cannot read Cloud marketplaces; MCP servers can still be added by hand.
    pub available: bool,
    /// The marketplaces, in the order they were added.
    pub items: Vec<MarketplaceView>,
}

/// What a plugin says about itself.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct PluginDisplayView {
    /// Its name for people.
    pub display_name: Option<String>,
    /// What it does.
    pub description: Option<String>,
    /// Who made it.
    pub author: Option<String>,
    /// Its page.
    pub homepage: Option<String>,
    /// Its version, as it says.
    pub version: Option<String>,
    /// Up to three suggested requests from the plugin manifest.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub examples: Option<Vec<String>>,
}

/// One file of a skill.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct SkillFileView {
    /// Its path in the skill's folder; `SKILL.md` is the skill itself.
    pub path: String,
    /// Its text.
    pub text: String,
}

/// One skill of a plugin, with all of its text: the bot follows it, so the owner reads it first.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct PluginSkillView {
    /// Its name in the plugin; a bot sees it as `<plugin>:<skill>`.
    pub name: String,
    /// Its files, `SKILL.md` among them.
    pub files: Vec<SkillFileView>,
    /// The other app's tool names it mentions.
    pub mentions: Vec<String>,
    /// Those Jian has nothing for ("this skill names `NotebookEdit`, which Jian does not have").
    pub without_counterpart: Vec<String>,
}

/// How an API key is sent.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub enum KeySchemeView {
    /// `Authorization: Bearer <key>`.
    Bearer,
    /// `Authorization: Basic <key>`.
    Basic,
    /// The key alone, in the header the server names.
    CustomHeader,
}

/// How a server is signed in to.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ServerAuthView {
    /// Nothing beyond its fields.
    None,
    /// A key, asked for as the field `api_key`.
    ApiKey {
        /// How it is sent.
        scheme: KeySchemeView,
        /// The header, for `customHeader`.
        header: Option<String>,
    },
    /// OAuth: after install, the owner signs in with `POST /v1/plugins/mcp/connect` and
    /// `{ "settings": { "accountId": <the server's account> } }`.
    Oauth {
        /// The client id the plugin gives; `null` registers one.
        client_id: Option<String>,
    },
    /// The owner's choice at install: a key (`apiKey`) or OAuth (`oauth`).
    Mixed {
        /// How the key is sent.
        scheme: KeySchemeView,
        /// The header, for `customHeader`.
        header: Option<String>,
        /// The OAuth client id the plugin gives; `null` registers one.
        client_id: Option<String>,
    },
}

/// A value a server asks the owner for at install.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct PluginFieldView {
    /// Its key: what `values` names it by.
    pub key: String,
    /// What to call it on screen.
    pub label: String,
    /// Whether it is a secret (shown masked; it goes to the vault).
    pub secret: bool,
    /// The default the plugin gives; a field without one must be filled in.
    pub default: Option<String>,
}

/// A remote MCP server of a plugin.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct PluginServerView {
    /// Its name in the plugin: what `values` and `auth` name it by.
    pub name: String,
    /// Its address, `${…}` placeholders as written.
    pub url: String,
    /// The headers it is sent with, values as written (placeholders, never a filled value).
    pub headers: Vec<(String, String)>,
    /// How it is signed in to.
    pub auth: ServerAuthView,
    /// What it asks for.
    pub fields: Vec<PluginFieldView>,
}

/// A part of a plugin Jian does not support.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct UnsupportedView {
    /// What it is: `command`, `agent`, `hook`, `lsp`, `outputStyle`, `theme`, `bin`, `monitor`,
    /// `workflow`, `app`, `dependency`, `server` or `path`.
    pub kind: String,
    /// Its name in the plugin.
    pub name: String,
    /// Why Jian does not run it.
    pub reason: String,
}

/// What a plugin brings, normalized.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct PluginBundleView {
    /// The plugin's own name.
    pub name: String,
    /// What it says about itself.
    pub display: PluginDisplayView,
    /// Its skills.
    pub skills: Vec<PluginSkillView>,
    /// Its remote MCP servers.
    pub servers: Vec<PluginServerView>,
    /// What Jian does not support, with why.
    pub unsupported: Vec<UnsupportedView>,
    /// Its hash: what `expectedHash` of an install or update names.
    pub hash: String,
    /// Whether it brings anything Jian can use (a skill or a server); one that does not cannot be
    /// installed.
    pub installable: bool,
}

/// `GET /v1/plugin-marketplaces/{id}/plugins/{name}`: a plugin before it is installed, at the
/// marketplace's last read.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct PluginPreview {
    /// The marketplace's id.
    pub marketplace_id: String,
    /// The plugin's name in it.
    pub entry: String,
    /// The marketplace's commit it was read at.
    pub marketplace_commit: String,
    /// The repository of its files.
    pub source_repo: String,
    /// Their commit: what an install is pinned to.
    pub source_commit: String,
    /// What it brings.
    pub bundle: PluginBundleView,
    /// Its install, when it is installed already.
    pub install_id: Option<String>,
}

/// How the owner chose to sign in to a server whose auth is `mixed`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub enum ServerAuthChoice {
    /// With the key given as the field `api_key`.
    ApiKey,
    /// With OAuth, after install.
    Oauth,
}

/// `POST /v1/plugin-marketplaces/{id}/plugins/{name}/install` and
/// `POST /v1/plugin-installs/{id}/update`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase", default)]
pub struct InstallPluginRequest {
    /// The values of the servers' fields: server name, then field key, then value. On an update
    /// a field left out keeps the value it had, when it had one.
    pub values: BTreeMap<String, BTreeMap<String, String>>,
    /// For a server whose auth is `mixed`: how the owner signs in. Left out, a server with an
    /// `api_key` value uses it, one without signs in with OAuth.
    pub auth: BTreeMap<String, ServerAuthChoice>,
    /// The bundle hash the owner was shown; another one (the marketplace changed meanwhile) is
    /// refused with 409 `changed`, so what is installed is what was read.
    pub expected_hash: Option<String>,
    /// The source commit visible when the owner chose to install or update.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expected_source_commit: Option<String>,
    /// The desktop worker to prepare immediately when the installation is saved.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub machine_id: Option<String>,
}

/// An installed plugin's server.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct InstalledServerView {
    /// Its name in the plugin.
    pub server: String,
    /// The `mcp` connector account that runs it.
    pub account_id: String,
    /// It signs in with OAuth and nobody has yet: `POST /v1/plugins/mcp/connect` with
    /// `{ "settings": { "accountId": <accountId> } }` starts it.
    pub needs_sign_in: bool,
}

/// An installed plugin.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct InstalledPluginView {
    /// The install's id.
    pub id: String,
    /// The plugin's name in its marketplace; its skills are `<name>:<skill>`.
    pub name: String,
    /// The marketplace it came from; `null` once that was removed (it then cannot update).
    pub marketplace_id: Option<String>,
    /// That marketplace's name: the plugin is `name@marketplaceName`.
    pub marketplace_name: String,
    /// Its repository.
    pub marketplace_repo: String,
    /// The ref it was read at.
    pub marketplace_ref: Option<String>,
    /// The repository of the plugin's files.
    pub source_repo: String,
    /// The commit the install is pinned to.
    pub source_commit: String,
    /// The installed bundle's hash.
    pub bundle_hash: String,
    /// What the plugin says about itself.
    pub display: PluginDisplayView,
    /// Its skills' names.
    pub skills: Vec<String>,
    /// Its servers.
    pub servers: Vec<InstalledServerView>,
    /// The marketplace now points to another version: `GET .../update` shows it.
    pub update_available: bool,
    /// When it was installed, UTC ISO 8601.
    pub installed_at: String,
    /// When it was last updated, UTC ISO 8601.
    pub updated_at: String,
}

/// `GET /v1/plugin-installs`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct InstalledPluginsList {
    /// The installed plugins, oldest first.
    pub items: Vec<InstalledPluginView>,
}

/// `GET /v1/plugin-installs/{id}`: the plugin and exactly what was installed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct InstalledPluginDetail {
    /// The install.
    pub plugin: InstalledPluginView,
    /// The bundle as installed.
    pub bundle: PluginBundleView,
}

/// A field an update asks for that the install has no value for.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct AskedFieldView {
    /// The server that asks.
    pub server: String,
    /// The field.
    pub field: PluginFieldView,
}

/// `GET /v1/plugin-installs/{id}/update`: what an update would change.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct PluginUpdatePreview {
    /// The plugin as installed.
    pub plugin: InstalledPluginView,
    /// The marketplace's commit the new version was read at.
    pub marketplace_commit: String,
    /// The repository of the new version's files.
    pub source_repo: String,
    /// Their commit.
    pub source_commit: String,
    /// The new version.
    pub bundle: PluginBundleView,
    /// The new version is the installed one: there is nothing to update.
    pub unchanged: bool,
    /// Skills it adds.
    pub skills_added: Vec<String>,
    /// Skills it removes, with the bots' choices about them.
    pub skills_removed: Vec<String>,
    /// Skills whose text changes.
    pub skills_changed: Vec<String>,
    /// Servers it adds.
    pub servers_added: Vec<String>,
    /// Servers it removes, with their secrets and the bots' choices.
    pub servers_removed: Vec<String>,
    /// Servers that stay but change (address, headers, auth or fields).
    pub servers_changed: Vec<String>,
    /// Fields with no value kept from the install: the update asks for these.
    pub fields_asked: Vec<AskedFieldView>,
}

/// One plugin skill as a bot has it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct AgentPluginSkillView {
    /// The install it belongs to.
    pub install_id: String,
    /// The plugin's name.
    pub plugin: String,
    /// The skill's name in the plugin.
    pub skill: String,
    /// What the bot sees: `<plugin>:<skill>`.
    pub name: String,
    /// When to use it.
    pub description: String,
    /// Whether the bot has it: on unless switched off for it.
    pub enabled: bool,
}

/// `GET /v1/agents/{id}/plugin-skills`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct AgentPluginSkillsList {
    /// Every installed plugin's skills, by plugin then skill.
    pub items: Vec<AgentPluginSkillView>,
}

/// `PUT /v1/agents/{id}/plugin-skills/{install}/{skill}`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct SetPluginSkillRequest {
    /// On or off for this bot.
    pub enabled: bool,
}
