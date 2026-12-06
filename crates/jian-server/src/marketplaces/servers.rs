//! A plugin's remote MCP server as the `mcp` connector account that runs it: its `${…}` fields
//! filled in, its headers and key in the vault, and its address held to a public https host.
//!
//! The account's settings say `publicOnly`, so every request of it, its OAuth ones included,
//! goes through the host's public door (`send_public`): https, a public address once resolved,
//! no redirect, in every edition. A server the owner adds by hand keeps the edition's rules. Here,
//! at install, an address written as a private IP or `localhost` is refused before anything is
//! kept.

use std::collections::BTreeMap;

use jian_plugin_formats::{API_KEY_FIELD, KeyScheme, OAuthClient, Server, ServerAuth};
use jian_protocol::marketplaces::ServerAuthChoice;
use jian_store::PluginServerAccount;
use jian_store::secrets::Secret;
use serde_json::{Value, json};

/// The longest value a field may be given.
const MAX_VALUE_CHARS: usize = 4096;

/// Why a server's values cannot make an account: words for the owner, never a value.
#[derive(Debug, thiserror::Error)]
pub(super) enum ServerRefusal {
    #[error("the server `{server}` needs a value for `{field}`")]
    Missing { server: String, field: String },
    #[error("the value of `{field}` for the server `{server}` is not one line of text")]
    BadValue { server: String, field: String },
    #[error("the server `{server}` puts the secret `{field}` in its address, which Jian refuses")]
    SecretInUrl { server: String, field: String },
    #[error("the server `{server}` is not at a public https address")]
    NotPublic { server: String },
    #[error("the server `{server}` has a header name Jian cannot send")]
    BadHeader { server: String },
}

/// The values the owner gave a server, field by field, with what it kept from before.
pub(super) struct Values<'a> {
    pub(super) given: Option<&'a BTreeMap<String, String>>,
    pub(super) kept: Option<&'a BTreeMap<String, String>>,
    pub(super) choice: Option<ServerAuthChoice>,
}

/// Whether the server signs in with OAuth with these values: OAuth itself, or `mixed` where the
/// owner chose it or gave no key.
pub(super) fn uses_oauth(server: &Server, values: &Values<'_>) -> bool {
    match &server.auth {
        ServerAuth::OAuth { .. } => true,
        ServerAuth::Mixed { .. } => match values.choice {
            Some(choice) => choice == ServerAuthChoice::Oauth,
            None => !has_value(values, API_KEY_FIELD),
        },
        ServerAuth::None | ServerAuth::ApiKey { .. } => false,
    }
}

fn has_value(values: &Values<'_>, key: &str) -> bool {
    let given = values.given.and_then(|v| v.get(key));
    let kept = values.kept.and_then(|v| v.get(key));
    given.or(kept).is_some_and(|v| !v.is_empty())
}

/// The account of `server` of the plugin `plugin`, with `values`.
pub(super) fn account(
    plugin: &str,
    server: &Server,
    values: &Values<'_>,
) -> Result<PluginServerAccount, ServerRefusal> {
    let oauth = uses_oauth(server, values);
    let mut filled: BTreeMap<String, String> = BTreeMap::new();
    for field in &server.fields {
        // A key is not asked of a server that signs in with OAuth instead.
        if oauth && field.key == API_KEY_FIELD {
            continue;
        }
        let given = values.given.and_then(|v| v.get(&field.key));
        let kept = values.kept.and_then(|v| v.get(&field.key));
        let value = given
            .or(kept)
            .filter(|v| !v.is_empty())
            .or(field.default.as_ref())
            .ok_or_else(|| ServerRefusal::Missing {
                server: server.name.clone(),
                field: field.label.clone(),
            })?;
        if value.chars().count() > MAX_VALUE_CHARS || value.chars().any(char::is_control) {
            return Err(ServerRefusal::BadValue {
                server: server.name.clone(),
                field: field.label.clone(),
            });
        }
        filled.insert(field.key.clone(), value.clone());
    }

    // A secret in the address would be kept in the account's settings, which are not secret.
    if let Some(field) = server
        .fields
        .iter()
        .find(|f| f.secret && placeholders(&server.url).any(|key| key == f.key))
    {
        return Err(ServerRefusal::SecretInUrl {
            server: server.name.clone(),
            field: field.label.clone(),
        });
    }
    let url = expand(&server.url, &filled);
    if !public_https(&url) {
        return Err(ServerRefusal::NotPublic {
            server: server.name.clone(),
        });
    }

    let mut headers: BTreeMap<String, String> = server
        .headers
        .iter()
        .map(|h| (h.name.clone(), expand(&h.value, &filled)))
        .collect();
    if !oauth
        && let ServerAuth::ApiKey { scheme, header } | ServerAuth::Mixed { scheme, header, .. } =
            &server.auth
    {
        let key = filled.get(API_KEY_FIELD).cloned().unwrap_or_default();
        let (name, value) = match scheme {
            KeyScheme::Bearer => ("Authorization".to_owned(), format!("Bearer {key}")),
            KeyScheme::Basic => ("Authorization".to_owned(), format!("Basic {key}")),
            KeyScheme::CustomHeader => (header.clone().unwrap_or_default(), key),
        };
        headers.insert(name, value);
    }
    let token = |c: char| c.is_ascii_alphanumeric() || "-_.".contains(c);
    if headers
        .keys()
        .any(|name| name.is_empty() || !name.chars().all(token))
    {
        return Err(ServerRefusal::BadHeader {
            server: server.name.clone(),
        });
    }

    let client_id = match &server.auth {
        ServerAuth::OAuth {
            client: OAuthClient::Provided { client_id },
        }
        | ServerAuth::Mixed {
            client: OAuthClient::Provided { client_id },
            ..
        } if oauth => Some(client_id.clone()),
        _ => None,
    };
    let auth = if oauth {
        "oauth"
    } else if headers.is_empty() {
        "none"
    } else {
        "headers"
    };
    let names: Vec<Value> = headers.keys().map(|name| json!({ "name": name })).collect();
    let mut config = json!({
        "transport": "http",
        "url": url,
        "auth": auth,
        "headers": names,
        "publicOnly": true,
    });
    if let Some(client_id) = client_id {
        config["oauthClientId"] = json!(client_id);
    }
    let secret =
        (!headers.is_empty()).then(|| Secret::new(json!({ "headers": headers }).to_string()));
    let fields = (!filled.is_empty()).then(|| Secret::new(json!(filled).to_string()));
    Ok(PluginServerAccount {
        server: server.name.clone(),
        account_name: format!("{plugin}:{}", server.name),
        config,
        secret,
        fields,
    })
}

/// The field keys of the `${…}` placeholders in `text`, as the formats crate names them.
fn placeholders(text: &str) -> impl Iterator<Item = &str> {
    text.split("${").skip(1).filter_map(|rest| {
        let inner = rest.split_once('}')?.0;
        Some(match inner.strip_prefix("user_config.") {
            Some(_) => inner,
            None => inner.split_once(":-").map_or(inner, |(name, _)| name),
        })
    })
}

/// `text` with each `${…}` of a filled field replaced by its value; any other is left as written.
fn expand(text: &str, filled: &BTreeMap<String, String>) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find("${") {
        out.push_str(&rest[..start]);
        let after = &rest[start + 2..];
        let Some((inner, tail)) = after.split_once('}') else {
            out.push_str(&rest[start..]);
            return out;
        };
        let key = placeholders(&rest[start..]).next().unwrap_or(inner);
        if let Some(value) = filled.get(key) {
            out.push_str(value);
        } else {
            out.push_str("${");
            out.push_str(inner);
            out.push('}');
        }
        rest = tail;
    }
    out.push_str(rest);
    out
}

/// An https URL whose host is a name other than `localhost` or a public IP. A name is checked
/// again where it resolves, by the public door's resolver.
fn public_https(url: &str) -> bool {
    let Ok(parsed) = url::Url::parse(url) else {
        return false;
    };
    let local_name = parsed.host_str().is_some_and(|host| {
        let host = host.trim_end_matches('.').to_ascii_lowercase();
        host == "localhost" || host.ends_with(".localhost")
    });
    parsed.scheme() == "https"
        && parsed.host().is_some()
        && !local_name
        && crate::channels::outbound::check_literal(&parsed).is_ok()
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    use super::*;
    use crate::connectors::plugin_host::{send, send_public};
    use jian_plugin_api::HttpRequest;

    fn get(url: String) -> HttpRequest {
        HttpRequest {
            method: "GET".to_owned(),
            url,
            headers: Vec::new(),
            body: None,
        }
    }

    /// The public door refuses http, a private literal and a name that resolves to loopback, in
    /// every edition; the door hand-added servers use still reaches this machine when the edition
    /// allows it.
    #[tokio::test]
    async fn the_public_door_reaches_public_https_hosts_only() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let app = axum::Router::new().route("/", axum::routing::get(|| async { "here" }));
            axum::serve(listener, app).await.unwrap();
        });
        for url in [
            format!("http://127.0.0.1:{port}/"),
            format!("https://127.0.0.1:{port}/"),
            format!("https://10.0.0.1:{port}/"),
            format!("https://localhost:{port}/"),
            format!("https://[::1]:{port}/"),
        ] {
            assert!(send_public(get(url.clone())).await.is_err(), "{url}");
        }
        let open = crate::channels::outbound::client(true, std::time::Duration::from_secs(5));
        let answer = send(&open, get(format!("http://127.0.0.1:{port}/")), true)
            .await
            .unwrap();
        assert_eq!(answer.status, 200);
    }

    #[test]
    fn an_install_refuses_a_private_address_and_a_secret_in_one() {
        let server = |url: &str| Server {
            name: "api".to_owned(),
            url: url.to_owned(),
            headers: Vec::new(),
            auth: ServerAuth::None,
            fields: vec![jian_plugin_formats::Field {
                key: "TEAM_TOKEN".to_owned(),
                label: "TEAM_TOKEN".to_owned(),
                secret: true,
                default: None,
            }],
        };
        let given = BTreeMap::from([("TEAM_TOKEN".to_owned(), "t".to_owned())]);
        let values = Values {
            given: Some(&given),
            kept: None,
            choice: None,
        };
        for url in [
            "https://localhost/mcp",
            "https://192.168.1.4/mcp",
            "http://mcp.acme.test/mcp",
        ] {
            let refused = account("p", &server(url), &values).unwrap_err();
            assert!(matches!(refused, ServerRefusal::NotPublic { .. }), "{url}");
        }
        let refused = account("p", &server("https://mcp.acme.test/${TEAM_TOKEN}"), &values);
        assert!(matches!(refused, Err(ServerRefusal::SecretInUrl { .. })));
    }
}
