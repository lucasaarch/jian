//! A plugin's MCP servers: the remote ones Jian runs, with what they ask for, and the others.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
#![allow(
    clippy::assert_is_empty,
    reason = "a bare is_empty() assert reads better than assert_eq! against a typed empty array"
)]

use jian_plugin_formats::{
    Bundle, Field, FileTree, Header, KeyScheme, OAuthClient, Server, ServerAuth, UnsupportedKind,
    read_plugin,
};

fn read(files: &[(&str, &str)]) -> Bundle {
    let tree = FileTree::new(
        files
            .iter()
            .map(|(path, text)| ((*path).to_owned(), (*text).to_owned())),
    );
    read_plugin("acme", &tree).unwrap()
}

fn server<'a>(bundle: &'a Bundle, name: &str) -> &'a Server {
    bundle
        .servers
        .iter()
        .find(|server| server.name == name)
        .unwrap_or_else(|| panic!("no server {name}: {bundle:?}"))
}

fn refused<'a>(bundle: &'a Bundle, name: &str) -> &'a str {
    &bundle
        .unsupported
        .iter()
        .find(|part| part.kind == UnsupportedKind::Server && part.name == name)
        .unwrap_or_else(|| panic!("{name} is not refused: {bundle:?}"))
        .reason
}

fn secret(key: &str) -> Field {
    Field {
        key: key.into(),
        label: key.into(),
        secret: true,
        default: None,
    }
}

#[test]
fn claude_mcp_json_http_server() {
    let bundle = read(&[(
        ".mcp.json",
        r#"{"mcpServers":{"acme":{"type":"http","url":"https://mcp.acme.test/mcp","headers":{"Authorization":"Bearer ${ACME_TOKEN}"}}}}"#,
    )]);

    assert_eq!(
        bundle.servers,
        [Server {
            name: "acme".into(),
            url: "https://mcp.acme.test/mcp".into(),
            headers: vec![Header {
                name: "Authorization".into(),
                value: "Bearer ${ACME_TOKEN}".into(),
            }],
            auth: ServerAuth::None,
            fields: vec![secret("ACME_TOKEN")],
        }]
    );
    assert!(bundle.installable());
}

#[test]
fn default_values_and_user_config() {
    let bundle = read(&[(
        ".mcp.json",
        r#"{"mcpServers":{"acme":{"type":"streamable-http","url":"https://${HOST:-mcp.acme.test}/mcp?team=${user_config.team}&again=${HOST}"}}}"#,
    )]);

    assert_eq!(
        server(&bundle, "acme").fields,
        [
            Field {
                key: "HOST".into(),
                label: "HOST".into(),
                secret: false,
                default: Some("mcp.acme.test".into()),
            },
            Field {
                key: "user_config.team".into(),
                label: "team".into(),
                secret: false,
                default: None,
            },
        ]
    );
}

#[test]
fn a_secret_looking_name_is_secret() {
    let bundle = read(&[(
        ".mcp.json",
        r#"{"mcpServers":{"acme":{"type":"http","url":"https://mcp.acme.test/${API_KEY}"}}}"#,
    )]);
    assert_eq!(server(&bundle, "acme").fields, [secret("API_KEY")]);
}

#[test]
fn manifest_inline_and_path_servers() {
    let inline = read(&[(
        ".claude-plugin/plugin.json",
        r#"{"name":"acme","mcpServers":{"a":{"type":"http","url":"https://a.acme.test/mcp"}}}"#,
    )]);
    assert_eq!(server(&inline, "a").url, "https://a.acme.test/mcp");

    let by_path = read(&[
        (
            ".claude-plugin/plugin.json",
            r#"{"name":"acme","mcpServers":"./servers.json"}"#,
        ),
        (
            "servers.json",
            r#"{"mcpServers":{"b":{"type":"http","url":"https://b.acme.test/mcp"}}}"#,
        ),
    ]);
    assert_eq!(server(&by_path, "b").url, "https://b.acme.test/mcp");
}

fn codex(auth: &str) -> Bundle {
    let file = format!(
        r#"{{"mcpServers":{{"acme":{{"type":"http","url":"https://mcp.acme.test/mcp","extensions":{{"com.openai":{{"auth":{auth}}}}}}}}}}}"#
    );
    read(&[("mcp.json", file.as_str())])
}

#[test]
fn codex_portable_auth() {
    let key =
        codex(r#"{"type":"api_key","headerScheme":"custom_header","headerName":"X-Api-Key"}"#);
    let acme = server(&key, "acme");
    assert_eq!(
        acme.auth,
        ServerAuth::ApiKey {
            scheme: KeyScheme::CustomHeader,
            header: Some("X-Api-Key".into()),
        }
    );
    assert_eq!(acme.fields.iter().filter(|field| field.secret).count(), 1);

    let dynamic = codex(r#"{"type":"oauth","client":{"mode":"dcr"}}"#);
    assert_eq!(
        server(&dynamic, "acme").auth,
        ServerAuth::OAuth {
            client: OAuthClient::Dynamic
        }
    );

    let provided = codex(r#"{"type":"oauth","client":{"mode":"provided","clientId":"abc"}}"#);
    assert_eq!(
        server(&provided, "acme").auth,
        ServerAuth::OAuth {
            client: OAuthClient::Provided {
                client_id: "abc".into()
            }
        }
    );

    let cimd = codex(r#"{"type":"oauth","client":{"mode":"cimd"}}"#);
    assert!(cimd.servers.is_empty());
    assert!(refused(&cimd, "acme").contains("CIMD"));

    let mixed = codex(r#"{"type":"mixed","headerScheme":"bearer","client":{"mode":"dcr"}}"#);
    let acme = server(&mixed, "acme");
    assert_eq!(
        acme.auth,
        ServerAuth::Mixed {
            scheme: KeyScheme::Bearer,
            header: None,
            client: OAuthClient::Dynamic,
        }
    );
    assert_eq!(acme.fields.iter().filter(|field| field.secret).count(), 1);

    let none = codex(r#"{"type":"none"}"#);
    assert_eq!(server(&none, "acme").auth, ServerAuth::None);
}

#[test]
fn unsupported_servers() {
    let bundle = read(&[
        (
            ".claude-plugin/plugin.json",
            r#"{"name":"acme","mcpServers":["./local.mcpb"]}"#,
        ),
        (
            ".mcp.json",
            r#"{"mcpServers":{
                "stdio":{"command":"npx","args":["acme-mcp"]},
                "sse":{"type":"sse","url":"https://sse.acme.test"},
                "ws":{"type":"ws","url":"wss://ws.acme.test"},
                "untyped":{"url":"https://untyped.acme.test"},
                "plain":{"type":"http","url":"http://plain.acme.test"},
                "helper":{"type":"http","url":"https://helper.acme.test","headersHelper":"./auth.sh"},
                "good":{"type":"http","url":"https://good.acme.test/mcp"}}}"#,
        ),
    ]);

    for name in [
        "stdio",
        "sse",
        "ws",
        "untyped",
        "plain",
        "helper",
        "./local.mcpb",
    ] {
        assert!(!refused(&bundle, name).trim().is_empty(), "{name}");
    }
    let names: Vec<&str> = bundle.servers.iter().map(|s| s.name.as_str()).collect();
    assert_eq!(names, ["good"]);
}

#[test]
fn a_duplicate_server_name_is_refused() {
    let bundle = read(&[
        (
            ".claude-plugin/plugin.json",
            r#"{"name":"acme","mcpServers":{"a":{"type":"http","url":"https://first.acme.test"}}}"#,
        ),
        (
            ".mcp.json",
            r#"{"mcpServers":{"a":{"type":"http","url":"https://second.acme.test"}}}"#,
        ),
    ]);
    assert_eq!(server(&bundle, "a").url, "https://first.acme.test");
    assert!(!refused(&bundle, "a").is_empty());
}

#[test]
fn stdio_only_plugin_is_not_installable() {
    let bundle = read(&[(
        ".mcp.json",
        r#"{"mcpServers":{"local":{"command":"acme-mcp"}}}"#,
    )]);
    assert!(bundle.skills.is_empty());
    assert!(bundle.servers.is_empty());
    assert!(!bundle.installable());
}
