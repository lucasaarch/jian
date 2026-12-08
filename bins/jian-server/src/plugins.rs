//! The plugins this build carries. The server knows none of them; the binary names them here, once.

use jian_plugin_api::PluginRegistry;

/// The plugins of this build. MCP is in every build; its command transport is the part that needs
/// `mcp-stdio`, which the self-hosted edition turns on.
#[must_use]
pub fn builtin_plugins() -> PluginRegistry {
    PluginRegistry::new()
        .with_all(jian_plugin_mcp::plugins())
        .with_all(jian_plugin_atlassian::plugins())
        .with_all(jian_plugin_clickup::plugins())
        .with_all(jian_plugin_canva::plugins())
        .with_all(jian_plugin_elevenlabs::plugins())
        .with_all(jian_plugin_figma::plugins())
        .with_all(jian_plugin_higgsfield::plugins())
        .with_all(jian_plugin_heygen::plugins())
        .with_all(jian_plugin_hostinger_mail::plugins())
        .with_all(jian_plugin_github::plugins())
        .with_all(jian_plugin_linear::plugins())
        .with_all(jian_plugin_composio::plugins())
        .with_all(jian_plugin_icloud_calendar::plugins())
        .with_all(jian_plugin_icloud_mail::plugins())
        .with_all(jian_plugin_notion::plugins())
        .with_all(jian_plugin_outlook_email::plugins())
        .with_all(jian_plugin_outlook_calendar::plugins())
        .with_all(jian_plugin_railway::plugins())
        .with_all(jian_plugin_shopify::plugins())
        .with_all(jian_plugin_slack::plugins())
        .with_all(jian_plugin_superpowers::plugins())
        .with_all(jian_plugin_teams::plugins())
        .with_all(jian_plugin_vercel::plugins())
        .with_all(jian_plugin_x::plugins())
}
