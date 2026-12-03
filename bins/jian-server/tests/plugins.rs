//! The plugin registry the binary builds: what an edition's features leave out is not there.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

#[cfg(not(feature = "mcp-stdio"))]
use jian_plugin_api::{HostError, PluginError};
use jian_server_bin::plugins::builtin_plugins;
use serde_json::json;

#[test]
fn the_registry_carries_the_three_plugins() {
    let registry = builtin_plugins();
    for id in ["mcp", "github", "linear"] {
        assert!(registry.get(id).is_some(), "{id} is not in the registry");
    }
}

/// The binary warns at boot about a plugin the registry rejects; a built-in one must never be.
#[test]
fn no_built_in_plugin_is_rejected() {
    assert_eq!(builtin_plugins().rejected(), &[] as &[(String, String)]);
}

/// A command server runs a program on the gateway's machine, which only the editions with the
/// `mcp-stdio` capability have.
#[cfg(not(feature = "mcp-stdio"))]
#[test]
fn a_build_without_the_command_transport_refuses_a_command_server() {
    let registry = builtin_plugins();
    let plugin = registry.get("mcp").unwrap();
    let refused = plugin
        .new_account(
            "local",
            &json!({ "transport": "stdio", "command": "mcp-server-fs" }),
        )
        .unwrap_err();
    assert!(
        matches!(&refused, PluginError::Host(HostError::Refused(why)) if why.contains("not enabled in this build")),
        "{refused}"
    );
}

#[cfg(feature = "mcp-stdio")]
#[test]
fn a_build_with_the_command_transport_takes_a_command_server() {
    let registry = builtin_plugins();
    let plugin = registry.get("mcp").unwrap();
    let made = plugin
        .new_account(
            "local",
            &json!({ "transport": "stdio", "command": "mcp-server-fs" }),
        )
        .unwrap();
    assert_eq!(made.kind, "server");
}
