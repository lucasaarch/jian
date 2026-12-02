//! The plugins this build carries. The server knows none of them; the binary names them here, once.

use jian_plugin_api::PluginRegistry;

/// The plugins of this build. MCP is in every build; its command transport is the part that needs
/// the `mcp-stdio` capability, decided inside the crate by the same feature.
#[must_use]
pub fn builtin_plugins() -> PluginRegistry {
    PluginRegistry::new()
        .with_all(jian_plugin_mcp::plugins())
        .with_all(jian_plugin_github::plugins())
        .with_all(jian_plugin_linear::plugins())
}
