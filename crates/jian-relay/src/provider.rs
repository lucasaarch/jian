//! The seam where one service's logic plugs into the relay.

use std::collections::BTreeMap;
use std::future::Future;
use std::pin::Pin;

use jian_protocol::relay::connect::External;
use jian_protocol::relay::link::UnboundReason;
use jian_protocol::relay::token::{AccessToken, TokenPair};
use jian_store::secrets::Secret;

use crate::RelayError;

/// A boxed future, so [`Provider`] can be used as `dyn Provider`.
pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// A provider's app registration, opaque to the relay: the binary builds it from its
/// environment and only the provider reads it.
#[derive(Debug, Default)]
pub struct ProviderApp {
    /// What is not secret: a client id, an app id, scopes.
    pub config: serde_json::Value,
    /// Named secrets: a client secret, a private key, a webhook signing secret.
    pub secrets: BTreeMap<String, Secret>,
}

/// What the relay hands a provider with every call.
#[derive(Debug, Clone, Copy)]
pub struct ProviderCtx<'a> {
    /// The relay's HTTP client. A provider makes every outbound call through it.
    pub http: &'a reqwest::Client,
    /// The provider's app registration.
    pub app: &'a ProviderApp,
    /// The relay's public origin, with no trailing slash.
    pub public_origin: &'a str,
    /// Now, in Unix seconds, by the relay's [`Clock`](crate::Clock): what a provider measures a
    /// webhook's age against, so a test moves a manual clock instead of signing for the real time.
    pub now: i64,
}

/// A sign-in to start.
#[derive(Debug, Clone, Copy)]
pub struct StartRequest<'a> {
    /// The relay-signed state to carry through the provider and back. The provider puts it in
    /// the URL as the provider expects, and does not interpret it.
    pub state: &'a str,
    /// The PKCE challenge, for a provider that supports one.
    pub code_challenge: &'a str,
    /// The relay's callback URL, which the provider returns the browser to.
    pub redirect_uri: &'a str,
    /// What the gateway's plugin asked for beyond the common call, such as scopes.
    pub params: Option<&'a serde_json::Value>,
}

/// A sign-in to finish: what the provider's redirect brought back.
#[derive(Debug, Clone, Copy)]
pub struct ExchangeRequest<'a> {
    /// The query parameters of the provider's redirect to the callback, except the state.
    pub query: &'a [(String, String)],
    /// The PKCE verifier whose challenge started the sign-in.
    pub code_verifier: &'a str,
    /// The callback URL the sign-in started with.
    pub redirect_uri: &'a str,
    /// What the gateway sent beyond the handle to prove access. Opaque to the relay.
    pub params: Option<&'a serde_json::Value>,
}

/// What a finished sign-in produced.
#[derive(Debug)]
pub struct Exchange {
    /// The tokens, for a provider whose calls the gateway makes itself. `None` when the relay
    /// mints tokens on request ([`Provider::mint_access`]).
    pub tokens: Option<TokenPair>,
    /// The external id to bind, with its label and opaque data. Returned only once the provider
    /// has shown that the person has access to it.
    pub external: External,
}

/// A webhook as it arrived.
#[derive(Debug, Clone, Copy)]
pub struct Webhook<'a> {
    /// The request headers, as received, in order.
    pub headers: &'a [(String, String)],
    /// The body, byte for byte: a signature covers it exactly.
    pub body: &'a [u8],
}

/// An immediate answer to the provider's HTTP request, instead of a delivery.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Challenge {
    /// The HTTP status.
    pub status: u16,
    /// The `Content-Type`.
    pub content_type: String,
    /// The body.
    pub body: Vec<u8>,
}

/// What a verified webhook means. Only an authenticated request ever gets one.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WebhookOutcome {
    /// Deliver the webhook to the gateways bound to any of these external ids.
    Deliver(Delivery),
    /// The webhook says these bindings ended on the provider's side (an uninstall, a revoked
    /// grant, a suspension). The relay turns it into a `Unbound` link frame carrying `reason`
    /// for every tenant bound to each external id, then removes those bindings, or marks them
    /// suspended for [`UnboundReason::Suspended`] and revives them for
    /// [`UnboundReason::Resumed`]. Nothing is delivered as a plain event.
    Unbind {
        /// The external ids whose bindings changed.
        external_ids: Vec<String>,
        /// What happened to them.
        reason: UnboundReason,
    },
    /// Authentic, and the provider wants an immediate answer instead of a delivery, such as the
    /// reply to a verification challenge that must be acknowledged within seconds. The relay
    /// answers with it and delivers nothing.
    Reply(Challenge),
    /// Authentic but of no interest: acknowledge it and deliver nothing.
    Ignore,
}

/// Whom a webhook is for.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Delivery {
    /// The external ids the event is about; the relay matches them to bindings.
    pub external_ids: Vec<String>,
    /// The provider's own id for this delivery, which a gateway uses as its idempotency
    /// backstop. `None` when the provider has none.
    pub delivery_id: Option<String>,
}

/// One service's logic, behind the relay's generic flow. The relay owns the HTTP routes, the
/// signed state, the one-time handles, the bindings and the delivery; a provider owns what only
/// that service knows. It is registered in [`Providers`](crate::Providers) under a
/// [`ProviderId`](jian_protocol::relay::ProviderId).
///
/// The relay stores no token. The gateway owns and persists the tokens of a provider it calls
/// itself; the relay's part is stateless: it exchanges a code once, refreshes on request with the
/// app secret, or mints a short-lived token for a bound external id.
///
/// The methods that need no network are plain functions; the ones that call the provider return
/// a [`BoxFuture`] and use [`ProviderCtx::http`]. A provider keeps no state of its own and
/// never stores a token: the relay stores bindings only.
pub trait Provider: Send + Sync {
    /// Builds the URL to send the browser to for a sign-in or an install, carrying
    /// [`StartRequest::state`] back unchanged.
    fn authorize_url(
        &self,
        ctx: &ProviderCtx<'_>,
        request: &StartRequest<'_>,
    ) -> Result<String, RelayError>;

    /// Finishes a sign-in: swaps what the redirect brought back for tokens and the external id
    /// to bind. It must prove the person has access to that external id, and fail with
    /// [`RelayError::AccessNotProven`] when it cannot; the relay binds nothing otherwise. A
    /// provider that proves access with a user token may drop that token afterwards when the
    /// relay later mints its tokens itself: [`Exchange::tokens`] is `None` then.
    fn exchange<'a>(
        &'a self,
        ctx: &'a ProviderCtx<'a>,
        request: ExchangeRequest<'a>,
    ) -> BoxFuture<'a, Result<Exchange, RelayError>>;

    /// Swaps a refresh token for a new pair, which the gateway persists: the relay keeps no copy.
    /// A stateless pass-through that adds the app secret the gateway does not hold. Fails with
    /// [`RelayError::RefreshInvalid`] when the provider says the token is no longer valid, and
    /// with [`RelayError::Unsupported`] by default, for a provider that issues no refresh tokens.
    fn refresh<'a>(
        &'a self,
        _ctx: &'a ProviderCtx<'a>,
        _refresh_token: &'a Secret,
    ) -> BoxFuture<'a, Result<TokenPair, RelayError>> {
        Box::pin(async {
            Err(RelayError::Unsupported {
                operation: "refresh",
            })
        })
    }

    /// Mints a short-lived access token for a bound external id, with the time it expires
    /// ([`AccessToken::expires_at`]) so the caller renews before then. The relay has already checked
    /// the binding. [`RelayError::Unsupported`] by default, for a provider whose tokens the
    /// gateway holds.
    fn mint_access<'a>(
        &'a self,
        _ctx: &'a ProviderCtx<'a>,
        _external_id: &'a str,
    ) -> BoxFuture<'a, Result<AccessToken, RelayError>> {
        Box::pin(async {
            Err(RelayError::Unsupported {
                operation: "minting access tokens",
            })
        })
    }

    /// Verifies a webhook (its signature, its age) and says what it means. This is the only
    /// method that sees a webhook, and it must authenticate it before answering anything, a
    /// challenge included: a request that does not verify is [`RelayError::WebhookRefused`], the
    /// relay answers it with a 401, and nothing is delivered or replied. It runs inside the
    /// provider's HTTP request, which some providers give three seconds: it makes no call out.
    fn verify_webhook(
        &self,
        ctx: &ProviderCtx<'_>,
        webhook: &Webhook<'_>,
    ) -> Result<WebhookOutcome, RelayError>;

    /// The request headers a delivered webhook keeps beside `content-type`, lowercase: the
    /// provider's event and delivery ids, which the gateway's plugin reads. Every other header is
    /// dropped before the outbox, and a signature never travels on, even if listed here: the
    /// relay checked it, and the gateway trusts the relay. None by default.
    fn webhook_headers(&self) -> &'static [&'static str] {
        &[]
    }
}
