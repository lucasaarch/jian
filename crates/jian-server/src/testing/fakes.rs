//! What a test hands the gateway in place of a network and a channel.

use std::sync::Arc;

/// A gateway that cannot reach any provider or models.dev: a closed port answers at once, with no
/// retry, so a test of the route's errors is quick and never leaves the machine.
pub fn no_network() -> crate::LlmAccess {
    let http = jian_llm::HttpConfig {
        max_retries: 0,
        ..jian_llm::HttpConfig::default()
    };
    crate::LlmAccess {
        catalog: jian_llm::ModelCatalog::new("http://127.0.0.1:9/models.json", http.clone()),
        http,
        ..crate::LlmAccess::default()
    }
}

/// The name the tests give a channel that needs nothing: no credential, one account per agent.
pub const FAKE_KIND: &str = "fakechat";

/// A channel's declarations, for a test's fake.
pub fn fake_spec(kind: &str) -> jian_channel_api::ChannelSpec {
    jian_channel_api::ChannelSpec::new(jian_channel_api::ChannelKind::new(kind))
}

/// A channel of `kind` whose every account is `fake`, declaring `spec`.
pub fn fake_provider(
    spec: jian_channel_api::ChannelSpec,
    fake: &jian_channel_api::fake::FakeChannel,
) -> Arc<dyn jian_channel_api::ChannelProvider> {
    Arc::new(jian_channel_api::fake::FakeProvider::sharing(
        spec,
        fake.clone(),
    ))
}

/// A channel that is registered but cannot open here.
pub fn unavailable_provider(
    spec: jian_channel_api::ChannelSpec,
) -> Arc<dyn jian_channel_api::ChannelProvider> {
    Arc::new(jian_channel_api::fake::FakeProvider::unavailable(spec))
}
