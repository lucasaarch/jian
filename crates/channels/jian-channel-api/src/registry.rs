//! The channels a gateway carries, built by the binary and injected into the server.

use std::collections::BTreeMap;
use std::sync::Arc;

use crate::{ChannelKind, ChannelProvider};

/// The registered channels, by name. Cloning shares them.
#[derive(Clone, Default)]
pub struct ChannelRegistry {
    providers: BTreeMap<ChannelKind, Arc<dyn ChannelProvider>>,
}

impl ChannelRegistry {
    /// A registry with no channels.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Adds a channel, replacing one registered under the same name. A name that is not
    /// [`well formed`](ChannelKind::is_well_formed) is left out: it could not be stored or put
    /// in a URL.
    #[must_use]
    pub fn with(mut self, provider: Arc<dyn ChannelProvider>) -> Self {
        let kind = provider.spec().kind.clone();
        if kind.is_well_formed() {
            self.providers.insert(kind, provider);
        }
        self
    }

    /// The channel registered as `name`.
    #[must_use]
    pub fn get(&self, name: &str) -> Option<&Arc<dyn ChannelProvider>> {
        self.providers.get(&ChannelKind::new(name))
    }

    /// Every channel, in name order.
    pub fn iter(&self) -> impl Iterator<Item = &Arc<dyn ChannelProvider>> {
        self.providers.values()
    }

    /// The names, in order.
    #[must_use]
    pub fn names(&self) -> Vec<&str> {
        self.providers.keys().map(ChannelKind::as_str).collect()
    }
}
