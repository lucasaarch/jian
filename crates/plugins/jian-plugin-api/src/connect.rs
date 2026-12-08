//! The connect flow: how a plugin turns a person's "connect this service" into an account.
//!
//! The gateway starts it ([`Plugin::connect_start`](crate::Plugin::connect_start)), the person
//! goes to the service (or the relay) and comes back, and the gateway finishes it
//! ([`Plugin::connect_finish`](crate::Plugin::connect_finish)). Between the two, the plugin keeps
//! what it needs in a [`PendingConnect`] that the host holds for a short time and hands back once.

use futures_util::future::BoxFuture;
use serde_json::Value;

use crate::account::{AccountId, AccountRef};
use crate::error::{HostError, PluginError};
use crate::host::{AppleMailEndpoint, HttpRequest, HttpResponse, RelayCall};
use crate::plugin::Permission;
use crate::secret::Secret;
use tokio::io::DuplexStream;

/// One thing a person fills in to connect: the plugin declares these
/// ([`Plugin::connect_fields`](crate::Plugin::connect_fields)) and a screen draws them without
/// knowing the plugin. The answers arrive as [`ConnectStart::settings`], an object keyed by
/// [`key`](Self::key).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ConnectField {
    /// The key of the answer in the settings.
    pub key: &'static str,
    /// What the person reads beside the field.
    pub label: &'static str,
    /// A credential: drawn hidden, and never shown again once kept.
    pub secret: bool,
    /// The person may leave it empty.
    pub optional: bool,
    /// A sentence of help under the field.
    pub help: &'static str,
    /// Where the person can get what the field asks for, when there is a page for it.
    pub help_url: Option<&'static str>,
}

/// What the gateway tells a plugin when a person starts connecting.
#[derive(Clone, Debug)]
pub struct ConnectStart {
    /// A fresh, unguessable reference for this attempt; it comes back in [`ConnectFinish`].
    pub account_ref: String,
    /// The name the person gave the account.
    pub name: String,
    /// Where the person returns to when the service is done, already checked by the gateway.
    pub return_to: String,
    /// The gateway's own public address that finishes this attempt by itself when a browser
    /// lands on it with `?handle=…`: what a [`ConnectMode::Browser`] plugin gives the relay as the
    /// place to send the person back to. It names the tenant and this attempt's `account_ref`,
    /// works once, and needs no token, so it is never shown to anyone but the person connecting.
    pub callback_url: String,
    /// The plugin's own settings the person filled in.
    pub settings: Value,
}

/// How a person connects a plugin, so a screen knows what to draw without knowing the plugin.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum ConnectMode {
    /// They fill in the plugin's [`ConnectField`]s and the account is made at once.
    #[default]
    Fields,
    /// They are sent to the service (through the relay) in their browser; the account appears
    /// when the browser comes back to [`ConnectStart::callback_url`].
    Browser,
}

/// Where the person goes next.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Started {
    /// The address to open in the person's browser.
    pub open_url: String,
}

/// What the gateway tells a plugin when the person comes back.
#[derive(Clone, Debug)]
pub struct ConnectFinish {
    /// The reference from [`ConnectStart::account_ref`].
    pub account_ref: String,
    /// The one-time handle the relay gave in place of a code, when a relay is involved.
    pub handle: Option<String>,
    /// The rest of what came back (query parameters), as the plugin reads them.
    pub params: Value,
}

/// What a plugin keeps between start and finish.
#[derive(Debug)]
pub struct PendingConnect {
    /// The reference it is kept under.
    pub account_ref: String,
    /// A PKCE verifier or similar secret that must not leave the gateway.
    pub verifier: Option<Secret>,
    /// Where the person returns to.
    pub return_to: String,
    /// Anything else the plugin needs to finish. Never a secret.
    pub data: Value,
}

/// An account a plugin asks the host to create when a connect finishes.
#[derive(Debug)]
pub struct NewAccount {
    /// The name people see.
    pub name: String,
    /// One of the plugin's [`kinds`](crate::Plugin::kinds).
    pub kind: String,
    /// The plugin's settings for the account. Never a secret.
    pub config: Value,
    /// The account's secret, which the host puts in the vault.
    pub secret: Option<Secret>,
}

/// What the host gives a plugin while it connects. `jian-server` implements it, bound to one
/// tenant.
pub trait ConnectHost: Send + Sync {
    /// Creates the account and stores its secret in the vault.
    fn create_account(&self, new: NewAccount) -> BoxFuture<'_, Result<AccountRef, HostError>>;

    /// Keeps `pending` until it is recalled or expires.
    fn remember(&self, pending: PendingConnect) -> BoxFuture<'_, Result<(), HostError>>;

    /// The pending connect for `account_ref`, if it is still there. One-time: it deletes what it
    /// returns, so a replayed finish finds nothing.
    fn recall<'a>(
        &'a self,
        account_ref: &'a str,
    ) -> BoxFuture<'a, Result<Option<PendingConnect>, HostError>>;

    /// Sends a request and reads the answer.
    fn http(&self, request: HttpRequest) -> BoxFuture<'_, Result<HttpResponse, HostError>>;

    /// Opens Apple's fixed IMAP or SMTP endpoint over validated TLS while connecting.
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

    /// One of this plugin's accounts in the tenant, to sign in to again. `None` when there is no
    /// such account, or it is another plugin's. The default knows none: it fails closed, so a host
    /// that does not override it is read-only for the plugin.
    fn account<'a>(
        &'a self,
        _id: &'a AccountId,
    ) -> BoxFuture<'a, Result<Option<AccountRef>, HostError>> {
        Box::pin(async { Ok(None) })
    }

    /// Replaces the secret of one of this plugin's accounts, keeping the account. Refused for an
    /// account that is not the plugin's. The default refuses every one: it fails closed, so a host
    /// that does not override it cannot have an account's secret replaced.
    fn replace_secret<'a>(
        &'a self,
        _id: &'a AccountId,
        _secret: Secret,
    ) -> BoxFuture<'a, Result<(), HostError>> {
        Box::pin(async {
            Err(HostError::Refused(
                "this host does not sign in to an account again".to_owned(),
            ))
        })
    }

    /// Makes a call to the Jian relay and answers its JSON (see
    /// [`PluginHost::relay`](crate::PluginHost::relay)). The default has no relay: it fails closed
    /// with [`HostError::RelayNotConfigured`].
    fn relay(&self, _call: RelayCall) -> BoxFuture<'_, Result<Value, HostError>> {
        Box::pin(async { Err(HostError::RelayNotConfigured) })
    }
}

/// The doors a plugin may use while connecting: the host's, narrowed to the plugin's declared
/// permissions.
pub struct ConnectContext<'a> {
    host: &'a dyn ConnectHost,
    granted: &'static [Permission],
}

impl<'a> ConnectContext<'a> {
    /// A context with the doors `granted` (the plugin's
    /// [`permissions`](crate::Plugin::permissions)).
    pub fn new(host: &'a dyn ConnectHost, granted: &'static [Permission]) -> Self {
        Self { host, granted }
    }

    fn allow(&self, permission: Permission) -> Result<(), PluginError> {
        if self.granted.contains(&permission) {
            Ok(())
        } else {
            Err(PluginError::NotPermitted(permission))
        }
    }

    /// Creates the account. Needs [`Permission::Accounts`].
    pub async fn create_account(&self, new: NewAccount) -> Result<AccountRef, PluginError> {
        self.allow(Permission::Accounts)?;
        Ok(self.host.create_account(new).await?)
    }

    /// Keeps a pending connect for [`recall`](Self::recall).
    pub async fn remember(&self, pending: PendingConnect) -> Result<(), PluginError> {
        Ok(self.host.remember(pending).await?)
    }

    /// Takes the pending connect for `account_ref`; a second call finds `None`.
    pub async fn recall(&self, account_ref: &str) -> Result<Option<PendingConnect>, PluginError> {
        Ok(self.host.recall(account_ref).await?)
    }

    /// One of the plugin's own accounts, to sign in to again; `None` when there is none such.
    /// Needs [`Permission::Accounts`].
    pub async fn account(&self, id: &AccountId) -> Result<Option<AccountRef>, PluginError> {
        self.allow(Permission::Accounts)?;
        Ok(self.host.account(id).await?)
    }

    /// Replaces the secret of one of the plugin's own accounts. Needs [`Permission::Accounts`].
    pub async fn replace_secret(&self, id: &AccountId, secret: Secret) -> Result<(), PluginError> {
        self.allow(Permission::Accounts)?;
        Ok(self.host.replace_secret(id, secret).await?)
    }

    /// Sends an outbound request. Needs [`Permission::Http`].
    pub async fn http(&self, request: HttpRequest) -> Result<HttpResponse, PluginError> {
        self.allow(Permission::Http)?;
        Ok(self.host.http(request).await?)
    }

    /// Opens Apple's fixed IMAP or SMTP endpoint over validated TLS while connecting.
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

    /// Calls the Jian relay: a sign-in's start or exchange. Needs [`Permission::Relay`].
    pub async fn relay(&self, call: RelayCall) -> Result<Value, PluginError> {
        self.allow(Permission::Relay)?;
        Ok(self.host.relay(call).await?)
    }
}
