//! Which providers an account can be of, and the pushes some of them deliver by.

use std::sync::{Arc, PoisonError};

use jian_channel_api::{ChannelError, ChannelProvider};
use jian_store::{ChannelAccountId, TenantId};

use super::{ChannelHub, locked};

impl ChannelHub {
    /// Tells the hub the gateway's public address, so a provider that can push is asked to
    /// deliver there instead of being polled. Accounts connected after this call.
    #[cfg(feature = "channel-webhooks")]
    pub fn push_through(&self, url: crate::PublicUrl) {
        *locked(&self.inner.public_url) = Some(url);
    }

    /// The header the secret of a delivery pushed for this account travels in, as its channel
    /// declared it. `None` when this instance does not hold the account, or its channel has no
    /// secret.
    #[must_use]
    pub fn secret_header_of(
        &self,
        tenant: &TenantId,
        account: &ChannelAccountId,
    ) -> Option<String> {
        locked(&self.inner.running)
            .get(&(tenant.clone(), account.clone()))
            .and_then(|live| live.secret_header.clone())
    }

    /// Hands the channel of an account the delivery its provider pushed. It enters like anything
    /// the channel fetches itself; a wrong secret enters nothing.
    ///
    /// # Errors
    ///
    /// [`ChannelError::NotConnected`] when this instance does not hold the account in that
    /// tenant, which is also what another tenant's account looks like;
    /// [`ChannelError::Unauthorized`] for a secret that is not the channel's.
    pub async fn push(
        &self,
        tenant: &TenantId,
        account: &ChannelAccountId,
        secret: Option<&str>,
        body: &[u8],
    ) -> Result<(), ChannelError> {
        let live = locked(&self.inner.running)
            .get(&(tenant.clone(), account.clone()))
            .cloned()
            .ok_or(ChannelError::NotConnected)?;
        live.channel.receive_push(secret, body).await
    }

    /// Delivers a webhook already authenticated by the public ingress and queued for this
    /// tenant's slot. Only the durable channel-webhook handler calls this path.
    #[cfg(feature = "channel-webhooks")]
    pub(crate) async fn push_verified(
        &self,
        tenant: &TenantId,
        account: &ChannelAccountId,
        body: &[u8],
    ) -> Result<(), ChannelError> {
        let live = locked(&self.inner.running)
            .get(&(tenant.clone(), account.clone()))
            .cloned()
            .ok_or(ChannelError::NotConnected)?;
        live.channel.receive_verified_push(body).await
    }

    /// Adds a channel, replacing one of the same name. The binary gives the hub its channels
    /// when it builds it; this is for tests, which add one to a running hub from outside the
    /// crate (so `cfg(test)` cannot reach it), hence hidden from the docs.
    #[doc(hidden)]
    pub fn register(&self, provider: Arc<dyn ChannelProvider>) {
        let mut registry = self
            .inner
            .registry
            .write()
            .unwrap_or_else(PoisonError::into_inner);
        *registry = std::mem::take(&mut *registry).with(provider);
    }

    /// The channel registered as `name`.
    #[must_use]
    pub fn provider(&self, name: &str) -> Option<Arc<dyn ChannelProvider>> {
        self.inner
            .registry
            .read()
            .unwrap_or_else(PoisonError::into_inner)
            .get(name)
            .cloned()
    }

    /// The registered names, in order.
    #[must_use]
    pub fn provider_names(&self) -> Vec<String> {
        self.inner
            .registry
            .read()
            .unwrap_or_else(PoisonError::into_inner)
            .names()
            .into_iter()
            .map(str::to_owned)
            .collect()
    }

    /// Whether `provider` is registered. A registered channel may still be unable to open here (its
    /// app was never set up), which [`HubError::NoProvider`](super::HubError::NoProvider) reports
    /// at connect.
    #[must_use]
    pub fn provides(&self, provider: &str) -> bool {
        self.provider(provider).is_some()
    }

    /// Whether an identity may be on `channel`: a registered channel, or `jian` for the panel.
    #[must_use]
    pub fn knows_identity_channel(&self, channel: &str) -> bool {
        channel == "jian" || self.provides(channel)
    }

    /// What a model is told about the channels an identity can be on: their names, and whatever
    /// each declared about addressing someone there.
    #[must_use]
    pub fn identity_channels_help(&self) -> String {
        let registry = self
            .inner
            .registry
            .read()
            .unwrap_or_else(PoisonError::into_inner)
            .clone();
        let mut names = registry.names();
        names.push("jian");
        let list = match names.split_last() {
            Some((last, rest)) if !rest.is_empty() => format!("{} or {last}", rest.join(", ")),
            _ => "jian".to_owned(),
        };
        let notes = registry.iter().filter_map(|provider| {
            let spec = provider.spec();
            spec.help
                .as_ref()
                .map(|text| format!("On {}: {text}", spec.kind))
        });
        std::iter::once(format!(
            "channel is {list} (jian is the owner, address `owner`)."
        ))
        .chain(notes)
        .collect::<Vec<_>>()
        .join(" ")
    }
}
