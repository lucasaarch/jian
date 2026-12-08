//! What a plugin may ask of Jian, and the context it asks through.

use futures_util::future::BoxFuture;
use serde_json::Value;
use tokio::io::DuplexStream;

use crate::account::{AccountId, AccountRef, AgentId};
use crate::error::{HostError, PluginError};
use crate::plugin::Permission;
use crate::secret::Secret;

/// An outbound request. The host sends it with the workspace's one HTTP client.
#[derive(Clone, Debug)]
pub struct HttpRequest {
    /// `GET`, `POST`, `PUT`, `PATCH` or `DELETE`.
    pub method: String,
    /// An `http` or `https` address.
    pub url: String,
    /// Headers, as name and value. A token goes here; it is not logged.
    pub headers: Vec<(String, String)>,
    /// The body, if any.
    pub body: Option<Vec<u8>>,
}

/// A call to the Jian relay. The host checks that `path` is one of the relay's calls for the
/// plugin's own provider, sets the `tenant` of the calls that carry one to its own, adds the relay
/// key and answers the relay's JSON.
#[derive(Clone)]
pub struct RelayCall {
    /// The call's path under the relay's URL, as `jian_protocol::relay` builds it
    /// (`/v1/connect/{provider}/start`).
    pub path: String,
    /// The JSON object the call takes. A refresh token may ride in it, so `Debug` never prints it.
    pub body: Value,
}

impl std::fmt::Debug for RelayCall {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("RelayCall")
            .field("path", &self.path)
            .finish_non_exhaustive()
    }
}

/// What came back.
#[derive(Clone, Debug)]
pub struct HttpResponse {
    /// The status code.
    pub status: u16,
    /// Headers, names in lowercase.
    pub headers: Vec<(String, String)>,
    /// The body, cut at the host's limit.
    pub body: Vec<u8>,
}

/// Apple's fixed iCloud Mail submission endpoints. The host resolves these names itself and
/// never accepts a host or port from a plugin.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AppleMailEndpoint {
    /// `imap.mail.me.com:993`, TLS from the first byte.
    Imap,
    /// `smtp.mail.me.com:587`, upgraded to TLS with STARTTLS before the stream is returned.
    Smtp,
}

/// An event for the agents' box. A wake picks it up like any other event of the agent.
#[derive(Clone, Debug, PartialEq)]
pub struct AgentEvent {
    /// What it is, in the plugin's words (`item.created`). The host prefixes it with the plugin's
    /// id, so two plugins do not share a kind.
    pub kind: String,
    /// What the agent reads of it. Never a secret.
    pub payload: Value,
    /// A key that makes the same event count once, even if the service sends it twice.
    pub key: Option<String>,
    /// The item of the service it is about, so the host can route it to the agent that works
    /// on it.
    pub item: Option<ItemRef>,
    /// The agent it is addressed to, when the plugin knows; `None` goes to every agent that
    /// reaches the account.
    pub agent: Option<AgentId>,
}

/// The longest `kind` of an item, in characters.
pub const MAX_ITEM_KIND_CHARS: usize = 32;
/// The longest `id` of an item, in characters.
pub const MAX_ITEM_ID_CHARS: usize = 200;

/// An item of a service: something an event is about, a thread is started about, or an action is
/// run on. The gateway never reads inside it; the plugin defines what `id` holds and parses it
/// itself.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ItemRef {
    /// What it is, in the plugin's words: lowercase letters, digits and `_`, up to
    /// [`MAX_ITEM_KIND_CHARS`].
    pub kind: String,
    /// Which one it is, as the plugin encodes it: visible ASCII with no space, up to
    /// [`MAX_ITEM_ID_CHARS`]. Ids are matched without regard to case.
    pub id: String,
}

impl ItemRef {
    /// Whether `kind` and `id` stay within the bounds above, so that neither can carry free
    /// text. The host checks every item it is given, from a person or from a plugin.
    ///
    /// # Errors
    ///
    /// What is wrong, in words for a person.
    pub fn check(&self) -> Result<(), &'static str> {
        let kind_ok = !self.kind.is_empty()
            && self.kind.len() <= MAX_ITEM_KIND_CHARS
            && self
                .kind
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_');
        if !kind_ok {
            return Err("an item's kind is lowercase letters, digits and _, up to 32");
        }
        let id_ok = !self.id.is_empty()
            && self.id.len() <= MAX_ITEM_ID_CHARS
            && self.id.bytes().all(|b| b.is_ascii_graphic());
        if !id_ok {
            return Err("an item's id is visible characters with no space, up to 200");
        }
        Ok(())
    }
}

/// What [`PluginHost::update_secret`] runs under the secret's lock: the current secret in, the new
/// one out, or why it could not be made (text without a secret in it).
pub type SecretChange<'a> =
    Box<dyn FnOnce(Secret) -> BoxFuture<'a, Result<Secret, String>> + Send + 'a>;

/// What the host gives a plugin. `jian-server` implements it, bound to one tenant; a plugin
/// never sees the store, the runtime or another tenant.
///
/// Every method takes the account it acts for, and the host answers only for the accounts of the
/// run it was made for.
pub trait PluginHost: Send + Sync {
    /// The account's secret from the vault, or `None` when none is stored.
    fn secret<'a>(
        &'a self,
        account: &'a AccountId,
    ) -> BoxFuture<'a, Result<Option<Secret>, HostError>>;

    /// Replaces the account's secret with what `change` makes of the current one, all under a
    /// lock the host holds for that secret: two calls at once (two requests that both find an
    /// OAuth token expired) take turns, and the second `change` sees the first's result. The
    /// answer is `false`, without calling `change`, when the account has no secret. If `change`
    /// fails the secret stays as it was and the error is the one `change` gave.
    fn update_secret<'a>(
        &'a self,
        account: &'a AccountId,
        change: SecretChange<'a>,
    ) -> BoxFuture<'a, Result<bool, HostError>>;

    /// Sends a request and reads the answer.
    fn http(&self, request: HttpRequest) -> BoxFuture<'_, Result<HttpResponse, HostError>>;

    /// Opens an Apple-only TLS stream. Needs [`Permission::AppleMail`].
    fn apple_mail_stream(
        &self,
        _endpoint: AppleMailEndpoint,
    ) -> BoxFuture<'_, Result<DuplexStream, HostError>> {
        Box::pin(async {
            Err(HostError::Refused(
                "this host does not provide the iCloud Mail transport".to_owned(),
            ))
        })
    }

    /// Sends a request that may reach only a public host over https, whatever the edition: for
    /// an address a plugin from a marketplace gave, not one the owner typed. The default refuses,
    /// so a host that cannot keep the rule fails closed.
    fn http_public(&self, _request: HttpRequest) -> BoxFuture<'_, Result<HttpResponse, HostError>> {
        Box::pin(async {
            Err(HostError::Refused(
                "this host cannot keep a request to public addresses only".to_owned(),
            ))
        })
    }

    /// Puts `event` in the box of the agents that reach the account.
    fn emit<'a>(
        &'a self,
        account: &'a AccountId,
        event: AgentEvent,
    ) -> BoxFuture<'a, Result<(), HostError>>;

    /// Takes the claim `key` for the account, once: `true` for the first caller, `false` while
    /// the claim is held. A host that keeps no claims says so with [`HostError::Refused`]; it
    /// never grants one it cannot keep.
    fn claim_once<'a>(
        &'a self,
        account: &'a AccountId,
        key: &'a str,
    ) -> BoxFuture<'a, Result<bool, HostError>>;

    /// Gives the claim `key` back, so that a retry may take it again.
    fn release_claim<'a>(&'a self, account: &'a AccountId, key: &'a str) -> BoxFuture<'a, ()>;

    /// The bearer token another account lends this one (the account's config names it as the one
    /// it borrows from), asked of that account's plugin at each use. `None` when the account
    /// borrows nothing. The default borrows none.
    fn borrowed_token<'a>(
        &'a self,
        _account: &'a AccountId,
    ) -> BoxFuture<'a, Result<Option<Secret>, HostError>> {
        Box::pin(async { Ok(None) })
    }

    /// Makes a call to the Jian relay and answers its JSON. The default has no relay: it fails
    /// closed with [`HostError::RelayNotConfigured`].
    fn relay(&self, _call: RelayCall) -> BoxFuture<'_, Result<Value, HostError>> {
        Box::pin(async { Err(HostError::RelayNotConfigured) })
    }
}

/// The one account a plugin call runs for, and the doors it may use: the host's, narrowed to the
/// plugin's declared permissions.
pub struct AccountContext<'a> {
    host: &'a dyn PluginHost,
    account: &'a AccountRef,
    granted: &'static [Permission],
}

impl<'a> AccountContext<'a> {
    /// A context for `account`, with the doors `granted` (the plugin's
    /// [`permissions`](crate::Plugin::permissions)).
    pub fn new(
        host: &'a dyn PluginHost,
        account: &'a AccountRef,
        granted: &'static [Permission],
    ) -> Self {
        Self {
            host,
            account,
            granted,
        }
    }

    /// The account the call is for.
    #[must_use]
    pub fn account(&self) -> &AccountRef {
        self.account
    }

    fn allow(&self, permission: Permission) -> Result<(), PluginError> {
        if self.granted.contains(&permission) {
            Ok(())
        } else {
            Err(PluginError::NotPermitted(permission))
        }
    }

    /// The account's secret. Needs [`Permission::Secret`].
    pub async fn secret(&self) -> Result<Secret, PluginError> {
        self.allow(Permission::Secret)?;
        self.host
            .secret(&self.account.id)
            .await?
            .ok_or(PluginError::NoSecret)
    }

    /// The token the account borrows from another account, if it borrows one. Needs
    /// [`Permission::Secret`].
    pub async fn borrowed_token(&self) -> Result<Option<Secret>, PluginError> {
        self.allow(Permission::Secret)?;
        Ok(self.host.borrowed_token(&self.account.id).await?)
    }

    /// Rewrites the account's secret under the host's lock for it (see
    /// [`PluginHost::update_secret`]). Needs [`Permission::SecretWrite`]. `Ok(false)`: no secret
    /// is stored.
    pub async fn update_secret(&self, change: SecretChange<'a>) -> Result<bool, PluginError> {
        self.allow(Permission::SecretWrite)?;
        Ok(self.host.update_secret(&self.account.id, change).await?)
    }

    /// Sends an outbound request. Needs [`Permission::Http`].
    pub async fn http(&self, request: HttpRequest) -> Result<HttpResponse, PluginError> {
        self.allow(Permission::Http)?;
        Ok(self.host.http(request).await?)
    }

    /// Opens Apple's fixed IMAP or SMTP endpoint over validated TLS. Needs
    /// [`Permission::AppleMail`].
    pub async fn apple_mail_stream(
        &self,
        endpoint: AppleMailEndpoint,
    ) -> Result<DuplexStream, PluginError> {
        self.allow(Permission::AppleMail)?;
        Ok(self.host.apple_mail_stream(endpoint).await?)
    }

    /// [`http`](Self::http) to a public https address only, in every edition (see the host's
    /// `http_public`). Needs [`Permission::Http`].
    pub async fn http_public(&self, request: HttpRequest) -> Result<HttpResponse, PluginError> {
        self.allow(Permission::Http)?;
        Ok(self.host.http_public(request).await?)
    }

    /// Tells the agents that reach this account something happened. Needs
    /// [`Permission::Events`].
    pub async fn emit(&self, event: AgentEvent) -> Result<(), PluginError> {
        self.allow(Permission::Events)?;
        Ok(self.host.emit(&self.account.id, event).await?)
    }

    /// Takes the claim `key` for this account once (`true`), so that work done on a service's
    /// say-so happens once. Needs [`Permission::Claims`].
    pub async fn claim_once(&self, key: &str) -> Result<bool, PluginError> {
        self.allow(Permission::Claims)?;
        Ok(self.host.claim_once(&self.account.id, key).await?)
    }

    /// Gives the claim `key` back after the work failed. Needs [`Permission::Claims`]; without
    /// it, nothing happens.
    pub async fn release_claim(&self, key: &str) {
        if self.allow(Permission::Claims).is_ok() {
            self.host.release_claim(&self.account.id, key).await;
        }
    }

    /// Calls the Jian relay (see [`PluginHost::relay`]). Needs [`Permission::Relay`].
    pub async fn relay(&self, call: RelayCall) -> Result<Value, PluginError> {
        self.allow(Permission::Relay)?;
        Ok(self.host.relay(call).await?)
    }
}
