use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use jian_protocol::relay::ProviderId;
use jian_store::DatabaseUrl;
use jian_store::secrets::Secret;

use crate::{Provider, ProviderApp};

/// Everything the relay needs, built by the binary: the library never reads the environment.
#[derive(Debug)]
pub struct RelayConfig {
    /// The relay's own Postgres database.
    pub database_url: DatabaseUrl,
    /// The most connections the database pool opens.
    pub max_connections: u32,
    /// The origin the relay is reached at, such as `https://relay.example`. Callback and webhook
    /// URLs are built under it.
    pub public_origin: String,
    /// Signs the state that carries a sign-in through the browser and back.
    pub state_secret: Secret,
    /// The providers this relay serves.
    pub providers: Providers,
}

/// The registry of providers, keyed by [`ProviderId`]. The binary registers each one with its
/// app configuration; a call for a provider that is not here is refused as unknown.
#[derive(Default)]
pub struct Providers {
    entries: HashMap<ProviderId, Entry>,
    /// Providers this relay knows but has no app for. Refused like an unknown one (the contract
    /// has one code for both), but saying so, so whoever runs the relay sees what to set.
    unconfigured: HashSet<ProviderId>,
}

struct Entry {
    provider: Arc<dyn Provider>,
    app: ProviderApp,
}

impl Providers {
    /// An empty registry.
    pub fn new() -> Self {
        Self::default()
    }

    /// Registers `provider` under `id` with its app configuration, replacing any earlier one.
    #[must_use]
    pub fn with(mut self, id: ProviderId, provider: Arc<dyn Provider>, app: ProviderApp) -> Self {
        self.unconfigured.remove(&id);
        self.entries.insert(id, Entry { provider, app });
        self
    }

    /// Marks `id` as a provider this relay knows but has no app for: its calls are refused as
    /// `unknown_provider` with a message that says it is not configured. A registered `id` is left
    /// as it is.
    #[must_use]
    pub fn not_configured(mut self, id: ProviderId) -> Self {
        if !self.entries.contains_key(&id) {
            self.unconfigured.insert(id);
        }
        self
    }

    /// Whether `id` was marked with [`not_configured`](Self::not_configured).
    pub(crate) fn is_unconfigured(&self, id: &ProviderId) -> bool {
        self.unconfigured.contains(id)
    }

    /// The provider and its app configuration, when `id` is registered.
    pub fn get(&self, id: &ProviderId) -> Option<(&Arc<dyn Provider>, &ProviderApp)> {
        self.entries
            .get(id)
            .map(|entry| (&entry.provider, &entry.app))
    }

    /// The registered ids, in no particular order.
    pub fn ids(&self) -> impl Iterator<Item = &ProviderId> {
        self.entries.keys()
    }
}

impl std::fmt::Debug for Providers {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_set().entries(self.entries.keys()).finish()
    }
}
