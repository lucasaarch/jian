//! The contract between the gateway and a chat provider: one [`Channel`] is one signed-in
//! account of one agent. The set of channels is open: each one is a [`ChannelProvider`] that a
//! binary puts in a [`ChannelRegistry`] and hands to the gateway, which names none of them.
//!
//! This crate is only the contract: ids, messages, events, errors and the trait. It does no IO
//! and names no provider's crate, so a provider can change how it is built (a Rust library today,
//! a sidecar process speaking to a Go one tomorrow) without the gateway noticing. E-mail and the
//! API server are not channels; they have no account that stays connected.
//!
//! The gateway talks to it, and each provider implements it. The server keeps the account, the
//! approved contacts and the inbox; the channel keeps the connection and, through a store the
//! gateway gives it, its session keys. Behind the `fake` feature there is an in-memory channel
//! for the tests of whoever drives one.

mod backoff;
mod error;
mod event;
#[cfg(feature = "fake")]
pub mod fake;
mod ids;
mod kind;
mod message;
mod provider;
mod registry;
mod session;
mod spec;

use futures_util::future::BoxFuture;
use futures_util::stream::BoxStream;

pub use backoff::Backoff;
pub use error::ChannelError;
pub use event::{ChannelEvent, ConnectionState, PairingMethod, PairingPrompt};
pub use ids::{ChatId, MediaRef, MessageId, ParticipantId};
pub use kind::ChannelKind;
pub use message::{
    ChatKind, Group, InboundBody, InboundMessage, MAX_MEDIA_BYTES, MediaInfo, MediaKind,
    OutboundContent, OutboundMessage, Participant, Reaction, SentMessage,
};
pub use provider::{
    ChannelConnect, ChannelInstall, ChannelProvider, ChannelWebhook, ConnectFinish, ConnectStart,
    MAX_WEBHOOK_BODY, Started, WebhookDelivery, WebhookOutcome, WebhookRequest,
};
pub use registry::ChannelRegistry;
pub use session::SessionStore;
pub use spec::{ChannelSpec, CredentialSpec, IngressSpec};

/// What a disconnect does to the session.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Disconnect {
    /// Close the connection and keep the session: [`PairingMethod::Resume`] brings it back.
    Keep,
    /// Close it and end the session at the provider, then forget its keys. The account must be
    /// paired again.
    LogOut,
}

/// One signed-in account on a provider.
///
/// Every method takes `&self`: a channel is shared between the task that holds its connection
/// and the requests that send through it. A channel never decides who may talk to the agent;
/// it reports what arrives and sends what it is told, and the gateway holds the rules.
///
/// Calls return boxed futures so a channel can be used as `dyn Channel`. A channel must not
/// leak its provider's types through any of them.
pub trait Channel: Send + Sync {
    /// Which provider this is.
    fn kind(&self) -> ChannelKind;

    /// Where the connection is now.
    fn state(&self) -> ConnectionState;

    /// Starts the connection, pairing first when `method` says so. It returns once the attempt is
    /// under way: the prompts to show and the outcome come as [`ChannelEvent`]s. A channel that
    /// loses the connection reconnects by itself, with [`Backoff`], until it is told to stop or
    /// the provider ends the session.
    fn connect(&self, method: PairingMethod) -> BoxFuture<'_, Result<(), ChannelError>>;

    /// What the channel reports, from now on. Each call is its own subscription; the stream ends
    /// when the channel is closed. A listener that falls too far behind loses the oldest events
    /// rather than stalling the connection, so a caller that must not lose a message writes it
    /// down (to the inbox) as it reads it.
    fn events(&self) -> BoxStream<'static, ChannelEvent>;

    /// Sends a message. `ChannelError::SendUncertain` means it may have gone out.
    fn send(&self, message: OutboundMessage) -> BoxFuture<'_, Result<SentMessage, ChannelError>>;

    /// Puts a reaction on a message, or takes it back.
    fn react(&self, reaction: Reaction) -> BoxFuture<'_, Result<(), ChannelError>>;

    /// Downloads an attachment that arrived in a message, at most [`MAX_MEDIA_BYTES`].
    fn download(&self, media: &MediaRef) -> BoxFuture<'_, Result<Vec<u8>, ChannelError>>;

    /// A group's name and members.
    fn group(&self, chat: &ChatId) -> BoxFuture<'_, Result<Group, ChannelError>>;

    /// Closes the connection. The event stream ends after the state change that says so.
    fn disconnect(&self, how: Disconnect) -> BoxFuture<'_, Result<(), ChannelError>>;

    /// Tells the channel it is being pushed its deliveries at `url`, so it stops fetching them.
    ///
    /// Called before [`connect`](Self::connect), and only by a gateway that can be reached from
    /// outside; a channel never told this polls. The default does nothing, for a provider
    /// that holds a connection of its own.
    fn use_push(&self, _url: String) {}

    /// Takes one delivery the provider pushed to the address given to
    /// [`use_push`](Self::use_push). `secret` is the shared secret the request carried, if any;
    /// a wrong or missing one is [`ChannelError::Unauthorized`] and nothing enters.
    fn receive_push(
        &self,
        _secret: Option<&str>,
        _body: &[u8],
    ) -> BoxFuture<'_, Result<(), ChannelError>> {
        Box::pin(async { Err(ChannelError::Unsupported("take pushed deliveries")) })
    }

    /// Takes a provider delivery whose signature was verified at a trusted HTTP ingress before
    /// it was queued for the tenant's slot owner. Implementations should parse and deliver it as
    /// they do [`receive_push`](Self::receive_push), but must not accept this path from HTTP.
    fn receive_verified_push(&self, _body: &[u8]) -> BoxFuture<'_, Result<(), ChannelError>> {
        Box::pin(async { Err(ChannelError::Unsupported("take verified queued deliveries")) })
    }

    /// An address that opens a chat with this account and has the person send `/start <start>`
    /// to it, as Telegram's bot links do. `start` is letters, digits, `_` and `-`, at most 64.
    /// `None` while the channel does not know its own name, or for a provider with no such link;
    /// the person then types the command.
    fn start_link(&self, _start: &str) -> Option<String> {
        None
    }
}
