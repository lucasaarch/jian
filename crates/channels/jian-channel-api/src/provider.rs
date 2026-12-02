//! A channel as the gateway holds it before any account exists: how to open one, and the two
//! optional doors that connect it from outside, a connect flow ([`ChannelConnect`]) and one
//! webhook shared by every account ([`ChannelWebhook`]).

use std::sync::Arc;

use futures_util::future::BoxFuture;
use zeroize::Zeroizing;

use crate::{Channel, ChannelError, ChannelSpec, SessionStore};

/// The largest body the gateway reads from a provider's shared webhook.
pub const MAX_WEBHOOK_BODY: usize = 1024 * 1024;

/// One channel the gateway can carry. A binary builds these and gives them to the gateway in a
/// [`ChannelRegistry`](crate::ChannelRegistry).
pub trait ChannelProvider: Send + Sync {
    /// What the channel declares about itself.
    fn spec(&self) -> &ChannelSpec;

    /// The [`Channel`] of one account, keeping its session in `store`. It only builds the
    /// object; connecting is the gateway's. `None` when this build or configuration cannot run
    /// the channel (an app that was never registered), which the gateway answers as "no
    /// provider".
    fn open(&self, store: Arc<dyn SessionStore>) -> Option<Arc<dyn Channel>>;

    /// How an account is linked by sending the person to the provider and back. `None` for a
    /// channel linked by pairing or by a credential.
    fn connect(&self) -> Option<&dyn ChannelConnect> {
        None
    }

    /// The webhook the provider calls for every account at once. `None` for a channel whose
    /// deliveries are fetched, or pushed per account.
    fn webhook(&self) -> Option<&dyn ChannelWebhook> {
        None
    }
}

/// What the gateway tells a channel when a person starts connecting an account.
#[derive(Clone, Debug)]
pub struct ConnectStart {
    /// A one-time value the gateway made and will check when the person comes back. The
    /// channel puts it in the address it sends the person to, unchanged.
    pub state: String,
}

/// Where the person goes next.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Started {
    /// The address to open in the person's browser.
    pub open_url: String,
}

/// What the person came back with.
#[derive(Clone, Debug)]
pub struct ConnectFinish {
    /// The authorization code the provider returned.
    pub code: Option<String>,
}

/// An account the provider installed: what the gateway records and keeps in the account's
/// session.
pub struct ChannelInstall {
    /// The account's own id on the provider (a workspace, a bot).
    pub address: String,
    /// Session entries to seal in the vault under their keys.
    pub session: Vec<(String, Zeroizing<Vec<u8>>)>,
}

impl ChannelInstall {
    /// An install at `address` with no session yet.
    #[must_use]
    pub fn new(address: impl Into<String>) -> Self {
        Self {
            address: address.into(),
            session: Vec::new(),
        }
    }

    /// Adds a session entry, which is wiped from memory when the install is dropped.
    #[must_use]
    pub fn keeping(mut self, key: impl Into<String>, value: impl Into<Vec<u8>>) -> Self {
        self.session
            .push((key.into(), Zeroizing::new(value.into())));
        self
    }
}

impl std::fmt::Debug for ChannelInstall {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("ChannelInstall")
            .field("address", &self.address)
            .field("session", &"<redacted>")
            .finish()
    }
}

/// A connect flow: the person goes to the provider and the provider sends them back.
pub trait ChannelConnect: Send + Sync {
    /// The address that starts the flow.
    ///
    /// # Errors
    ///
    /// [`ChannelError::NotConfigured`] when the gateway has no credentials for the provider.
    fn start(&self, request: ConnectStart) -> BoxFuture<'_, Result<Started, ChannelError>>;

    /// Turns what the person came back with into an installed account.
    ///
    /// # Errors
    ///
    /// [`ChannelError::InvalidTarget`] for a code that is not usable,
    /// [`ChannelError::Transport`] when the provider did not complete the exchange.
    fn finish(&self, request: ConnectFinish)
    -> BoxFuture<'_, Result<ChannelInstall, ChannelError>>;
}

/// An HTTP delivery to a provider's shared webhook, with only the headers the channel declared in
/// [`IngressSpec::webhook_headers`](crate::IngressSpec::webhook_headers).
#[derive(Clone, Debug)]
pub struct WebhookRequest {
    /// Declared headers present on the request: lowercase name, value.
    pub headers: Vec<(String, String)>,
    /// The raw body, which a signature covers.
    pub body: Vec<u8>,
}

impl WebhookRequest {
    /// The value of a declared header.
    #[must_use]
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(key, _)| key == name)
            .map(|(_, value)| value.as_str())
    }
}

/// A verified delivery for the accounts at one address.
#[derive(Clone, Debug)]
pub struct WebhookDelivery {
    /// The address the delivery is for: every account of the channel linked there gets it.
    pub address: String,
    /// The provider's id for the delivery, so a repeat is queued once per account.
    pub dedup: String,
    /// What the account's channel receives through
    /// [`Channel::receive_verified_push`](crate::Channel::receive_verified_push).
    pub body: Vec<u8>,
}

/// What the gateway does with a verified request.
#[derive(Clone, Debug)]
pub enum WebhookOutcome {
    /// Answer with this JSON text and queue nothing: the provider's handshake.
    Respond(String),
    /// Answer with no content and queue nothing: an event the channel does not use.
    Ignore,
    /// Queue the delivery for the accounts at its address.
    Deliver(WebhookDelivery),
}

/// The webhook a provider calls for all of its accounts. The gateway has no token for the
/// caller, so the channel verifies the request itself.
pub trait ChannelWebhook: Send + Sync {
    /// Verifies and reads one request.
    ///
    /// # Errors
    ///
    /// [`ChannelError::Unauthorized`] for a bad signature, [`ChannelError::NotConfigured`] when
    /// the gateway has nothing to verify with, [`ChannelError::TooLarge`] for a delivery that
    /// cannot be queued, [`ChannelError::InvalidTarget`] for one that is not usable.
    fn receive(&self, request: &WebhookRequest) -> Result<WebhookOutcome, ChannelError>;
}
