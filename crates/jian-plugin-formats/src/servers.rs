//! A plugin's MCP servers. Jian runs remote ones only (streamable HTTP over https); every other
//! server is listed as unsupported with the reason, so nothing of a plugin runs on a machine.

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::bundle::{Unsupported, UnsupportedKind};
use crate::fields::{Field, scan};
use crate::manifest::paths;
use crate::paths::inside;
use crate::tree::FileTree;

/// A remote MCP server of a plugin.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Server {
    /// Its name in the plugin, unique there.
    pub name: String,
    /// Its https URL, with its `${…}` placeholders as written.
    pub url: String,
    /// Headers it is sent with, sorted by name, values as written.
    pub headers: Vec<Header>,
    /// How it is signed in to.
    pub auth: ServerAuth,
    /// What the owner fills in at install, in the order it appears.
    pub fields: Vec<Field>,
}

/// A header a server is sent with.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Header {
    /// The header's name.
    pub name: String,
    /// Its value, with its `${…}` placeholders as written.
    pub value: String,
}

/// How a server is signed in to, from Codex's `extensions["com.openai"].auth`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ServerAuth {
    /// Nothing, or what its headers already carry. A server that wants OAuth anyway is found on
    /// its first refusal by the existing MCP flow.
    None,
    /// A key the owner gives at install (the field [`API_KEY_FIELD`]).
    ApiKey {
        /// How the key is sent.
        scheme: KeyScheme,
        /// The header for [`KeyScheme::CustomHeader`].
        header: Option<String>,
    },
    /// OAuth, through the existing MCP OAuth flow.
    #[serde(rename = "oauth")]
    OAuth {
        /// How the client is registered.
        client: OAuthClient,
    },
    /// Either a key or OAuth, the owner's choice.
    Mixed {
        /// How the key is sent.
        scheme: KeyScheme,
        /// The header for [`KeyScheme::CustomHeader`].
        header: Option<String>,
        /// How the OAuth client is registered.
        client: OAuthClient,
    },
}

/// How an API key is sent.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum KeyScheme {
    /// `Authorization: Bearer <key>`.
    Bearer,
    /// `Authorization: Basic <key>`.
    Basic,
    /// The key alone, in a header the server names.
    CustomHeader,
}

/// How an OAuth client is registered.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "mode",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum OAuthClient {
    /// Dynamic client registration.
    Dynamic,
    /// A client id the plugin gives.
    Provided {
        /// The client id.
        client_id: String,
    },
}

/// The key of the secret field that holds the key of [`ServerAuth::ApiKey`] and
/// [`ServerAuth::Mixed`].
pub const API_KEY_FIELD: &str = "api_key";

/// Where servers may be listed besides the manifest, in lookup order: Claude's and Codex's legacy
/// file, then the portable one.
const FILES: [&str; 2] = [".mcp.json", "mcp.json"];

/// The plugin's remote servers, sorted by name; the rest go to `unsupported`. A name used twice
/// keeps its first server.
pub(crate) fn read(
    manifest: &Map<String, Value>,
    tree: &FileTree,
    unsupported: &mut Vec<Unsupported>,
) -> Vec<Server> {
    let mut refused = Vec::new();
    let mut refuse = |name: &str, reason: &str| {
        refused.push(Unsupported {
            kind: UnsupportedKind::Server,
            name: name.to_owned(),
            reason: reason.to_owned(),
        });
    };
    let mut maps: Vec<Map<String, Value>> = Vec::new();
    let mut files: Vec<String> = Vec::new();
    if let Some(Value::Object(map)) = manifest.get("mcpServers") {
        maps.push(map.clone());
    }
    for path in paths(manifest, "mcpServers") {
        let extension = std::path::Path::new(path).extension();
        if extension
            .is_some_and(|ext| ext.eq_ignore_ascii_case("mcpb") || ext.eq_ignore_ascii_case("dxt"))
        {
            refuse(
                path,
                "it is a bundle of local code, which Jian does not run",
            );
        } else if let Some(file) = inside(path) {
            files.push(file);
        } else {
            refuse(path, "the path leaves the plugin's directory");
        }
    }
    files.extend(FILES.map(str::to_owned));
    for file in &files {
        let Some(text) = tree.get(file) else {
            if !FILES.contains(&file.as_str()) {
                refuse(file, "the file is not in the plugin");
            }
            continue;
        };
        match serde_json::from_str::<Value>(text) {
            Ok(Value::Object(mut map)) => match map.remove("mcpServers") {
                Some(Value::Object(servers)) => maps.push(servers),
                // A file may also be the map of servers itself.
                _ => maps.push(map),
            },
            _ => refuse(file, "the file is not a JSON object"),
        }
    }
    let mut seen = BTreeSet::new();
    let mut servers = BTreeMap::new();
    for (name, raw) in maps.iter().flatten() {
        if !seen.insert(name.clone()) {
            refuse(name, "another server of the plugin has this name");
            continue;
        }
        match server(name, raw) {
            Ok(server) => {
                servers.insert(name.clone(), server);
            }
            Err(reason) => refuse(name, &reason),
        }
    }
    unsupported.extend(refused);
    servers.into_values().collect()
}

fn server(name: &str, raw: &Value) -> Result<Server, String> {
    let Some(raw) = raw.as_object() else {
        return Err("it is not a server definition".into());
    };
    if raw.contains_key("command") {
        return Err("it runs a local program (stdio), which Jian does not run".into());
    }
    if raw.contains_key("headersHelper") {
        return Err("it gets its headers by running a program, which Jian does not do".into());
    }
    match raw.get("type").and_then(Value::as_str) {
        Some("http" | "streamable-http") => {}
        Some(kind) => {
            return Err(format!(
                "Jian runs only streamable HTTP servers, not {kind}"
            ));
        }
        None => return Err("it does not say its transport; Jian runs only `http` servers".into()),
    }
    let Some(url) = raw.get("url").and_then(Value::as_str) else {
        return Err("it has no url".into());
    };
    if !is_https(url) {
        return Err(format!("{url} is not an https URL"));
    }
    let mut headers = Vec::new();
    for (header, value) in raw
        .get("headers")
        .and_then(Value::as_object)
        .into_iter()
        .flatten()
    {
        let Some(value) = value.as_str() else {
            return Err(format!("its header {header} is not text"));
        };
        headers.push(Header {
            name: header.clone(),
            value: value.to_owned(),
        });
    }
    headers.sort_by(|a, b| a.name.cmp(&b.name));
    let auth = raw
        .get("extensions")
        .and_then(|extensions| extensions.get("com.openai")?.get("auth"))
        .map_or(Ok(ServerAuth::None), auth)?;
    let mut fields = Vec::new();
    scan(url, false, &mut fields);
    for header in &headers {
        scan(&header.value, true, &mut fields);
    }
    if matches!(auth, ServerAuth::ApiKey { .. } | ServerAuth::Mixed { .. }) {
        fields.push(Field {
            key: API_KEY_FIELD.to_owned(),
            label: "API key".to_owned(),
            secret: true,
            default: None,
        });
    }
    Ok(Server {
        name: name.to_owned(),
        url: url.to_owned(),
        headers,
        auth,
        fields,
    })
}

/// Whether `url` has the https scheme and something after it, checked on the text: a URL with a
/// placeholder in its host (`https://${HOST}/mcp`) does not parse yet.
pub(crate) fn is_https(url: &str) -> bool {
    url.len() > 8
        && url
            .get(..8)
            .is_some_and(|scheme| scheme.eq_ignore_ascii_case("https://"))
}

fn key_of(raw: &Value) -> Result<(KeyScheme, Option<String>), String> {
    let text = |key: &str| raw.get(key).and_then(Value::as_str);
    let scheme = match text("headerScheme") {
        None | Some("bearer") => KeyScheme::Bearer,
        Some("basic") => KeyScheme::Basic,
        Some("custom_header") => KeyScheme::CustomHeader,
        Some(other) => {
            return Err(format!(
                "its key is sent as {other}, which Jian does not know"
            ));
        }
    };
    let header = text("headerName").map(str::to_owned);
    if scheme == KeyScheme::CustomHeader && header.is_none() {
        return Err("its key goes in a header it does not name".into());
    }
    Ok((scheme, header))
}

fn client_of(raw: &Value) -> Result<OAuthClient, String> {
    let client = raw.get("client");
    match client.and_then(|client| client.get("mode")?.as_str()) {
        None | Some("dcr") => Ok(OAuthClient::Dynamic),
        Some("provided") => client
            .and_then(|client| client.get("clientId")?.as_str())
            .map(|id| OAuthClient::Provided {
                client_id: id.to_owned(),
            })
            .ok_or_else(|| "its OAuth client id is missing".to_owned()),
        Some("cimd") => {
            Err("OAuth with a client ID metadata document (CIMD) is not supported yet".into())
        }
        Some(other) => Err(format!("its OAuth client mode {other} is not supported")),
    }
}

fn auth(raw: &Value) -> Result<ServerAuth, String> {
    match raw.get("type").and_then(Value::as_str) {
        None | Some("none") => Ok(ServerAuth::None),
        Some("api_key") => {
            key_of(raw).map(|(scheme, header)| ServerAuth::ApiKey { scheme, header })
        }
        Some("oauth") => client_of(raw).map(|client| ServerAuth::OAuth { client }),
        Some("mixed") => {
            let (scheme, header) = key_of(raw)?;
            Ok(ServerAuth::Mixed {
                scheme,
                header,
                client: client_of(raw)?,
            })
        }
        Some(other) => Err(format!("its sign-in ({other}) is not supported")),
    }
}
