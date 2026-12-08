//! What the gateway gives a plugin while it runs: [`ServerHost`], bound to one account of one
//! tenant, and the events and outbound requests that go through it.

use std::sync::Mutex;
use std::time::Duration;

use futures_util::future::BoxFuture;
use jian_plugin_api::{
    AccountId, AgentEvent, AppleMailEndpoint, HostError, HttpRequest, HttpResponse, PluginHost,
    PluginRegistry, RelayCall, Secret, SecretChange,
};
use jian_runtime::system_now_ms;
use jian_store::secrets::RefreshError;
use jian_store::{ConnectorAccountId, Database, NewEvent, TenantCtx, connector_secret_owner};
use serde_json::Value;

/// The most an answer to a plugin's request may hold; the rest is cut.
const MAX_RESPONSE_BYTES: usize = 4 * 1024 * 1024;
/// How long a plugin's request may take, whole.
pub(crate) const HTTP_TIMEOUT: Duration = Duration::from_secs(60);

/// What a plugin may ask of the gateway during one call. Bound to one account: asking for
/// another's secret, or to write an event for another's agents, is refused.
pub struct ServerHost<'a> {
    pub(crate) db: &'a Database,
    pub(crate) ctx: &'a TenantCtx,
    pub(crate) plugin: &'a str,
    pub(crate) account: &'a AccountId,
    pub(crate) http: &'a reqwest::Client,
    pub(crate) allow_internal: bool,
    pub(crate) registry: &'a PluginRegistry,
    /// The relay the plugin's calls go to, for its own provider and this tenant only.
    pub(crate) relay: &'a crate::RelayClient,
    /// Where the events of an action that opens a thread are held until the plugin has accepted
    /// it; the host then delivers them into the thread. `None` delivers at once.
    pub(crate) held: Option<&'a Mutex<Vec<AgentEvent>>>,
}

pub(crate) fn failed(error: impl std::fmt::Display) -> HostError {
    HostError::Failed(error.to_string())
}

impl ServerHost<'_> {
    pub(crate) fn own(&self, account: &AccountId) -> Result<ConnectorAccountId, HostError> {
        if account == self.account {
            Ok(ConnectorAccountId::new(account.as_str()))
        } else {
            Err(HostError::Refused(
                "this run does not reach that account".to_owned(),
            ))
        }
    }
}

impl PluginHost for ServerHost<'_> {
    fn secret<'a>(
        &'a self,
        account: &'a AccountId,
    ) -> BoxFuture<'a, Result<Option<Secret>, HostError>> {
        Box::pin(async move {
            let id = self.own(account)?;
            let secret = self
                .db
                .connector_account_secret(self.ctx, &id)
                .await
                .map_err(|_| failed("the vault could not be read"))?;
            Ok(secret.map(|s| Secret::new(s.expose())))
        })
    }

    fn borrowed_token<'a>(
        &'a self,
        account: &'a AccountId,
    ) -> BoxFuture<'a, Result<Option<Secret>, HostError>> {
        Box::pin(async move {
            let id = self.own(account)?;
            Ok(self.lent_token(&id).await?.map(Secret::new))
        })
    }

    fn update_secret<'a>(
        &'a self,
        account: &'a AccountId,
        change: SecretChange<'a>,
    ) -> BoxFuture<'a, Result<bool, HostError>> {
        Box::pin(async move {
            let id = self.own(account)?;
            self.db
                .vault()
                .refresh(
                    self.ctx,
                    &connector_secret_owner(&id),
                    |current| async move {
                        change(Secret::new(current.expose()))
                            .await
                            .map(|next| jian_store::secrets::Secret::new(next.expose()))
                    },
                )
                .await
                .map_err(|error| match error {
                    RefreshError::Transform(message) => HostError::Failed(message),
                    RefreshError::Store(_) => failed("the vault could not be updated"),
                })
        })
    }

    fn http(&self, request: HttpRequest) -> BoxFuture<'_, Result<HttpResponse, HostError>> {
        Box::pin(async move { send(self.http, request, self.allow_internal).await })
    }

    fn apple_mail_stream(
        &self,
        endpoint: AppleMailEndpoint,
    ) -> BoxFuture<'_, Result<tokio::io::DuplexStream, HostError>> {
        Box::pin(crate::connectors::apple_mail::open_stream(endpoint))
    }

    fn http_public(&self, request: HttpRequest) -> BoxFuture<'_, Result<HttpResponse, HostError>> {
        Box::pin(send_public(request))
    }

    fn emit<'a>(
        &'a self,
        account: &'a AccountId,
        event: AgentEvent,
    ) -> BoxFuture<'a, Result<(), HostError>> {
        Box::pin(async move {
            let id = self.own(account)?;
            if let Some(held) = self.held {
                held.lock().map_err(|_| failed("poisoned"))?.push(event);
                return Ok(());
            }
            deliver(self.db, self.ctx, (self.plugin, None), &id, event)
                .await
                .map(drop)
        })
    }

    fn claim_once<'a>(
        &'a self,
        account: &'a AccountId,
        key: &'a str,
    ) -> BoxFuture<'a, Result<bool, HostError>> {
        Box::pin(self.claim(account, key))
    }

    fn release_claim<'a>(&'a self, account: &'a AccountId, key: &'a str) -> BoxFuture<'a, ()> {
        Box::pin(self.unclaim(account, key))
    }

    fn relay(&self, call: RelayCall) -> BoxFuture<'_, Result<Value, HostError>> {
        Box::pin(self.relay.plugin_call(self.plugin, self.ctx.id(), call))
    }
}

/// Writes a plugin's event into the inbox of the agents that reach `account`, kind prefixed with
/// the plugin's id.
///
/// An event addressed to an agent goes to that agent alone, and it is refused when the agent does
/// not reach the account. One about an item goes to the threads linked to that item, and to every
/// agent that reaches the account when none is linked (or none of those agents still reaches it).
pub(crate) async fn deliver(
    db: &Database,
    ctx: &TenantCtx,
    (plugin, into): (&str, Option<&jian_store::ThreadId>),
    account: &ConnectorAccountId,
    event: AgentEvent,
) -> Result<usize, HostError> {
    // Only an event addressed to an agent may be written into a thread, and only to that agent:
    // the host never decides who hears it.
    if into.is_some() && event.agent.is_none() {
        return Err(HostError::Refused(
            "an event without an agent cannot be written into a thread".to_owned(),
        ));
    }
    let kind = format!("plugin.{plugin}.{}", event.kind);
    if event.agent.is_none()
        && let Some(item) = &event.item
    {
        let mut told = 0;
        for (agent, thread) in
            crate::connectors::plugin_items::linked_threads(db, ctx, plugin, account, item).await?
        {
            let key = event.key.as_ref().map(|key| format!("{key}:{thread}"));
            let target = (Some(&agent), Some(&thread));
            told += write(db, ctx, account, target, (&kind, &event.payload, key)).await?;
        }
        if told > 0 {
            return Ok(told);
        }
    }
    let only = event
        .agent
        .as_ref()
        .map(|agent| jian_store::AgentId::new(agent.as_str()));
    let written = write(
        db,
        ctx,
        account,
        (only.as_ref(), into),
        (&kind, &event.payload, event.key.clone()),
    )
    .await?;
    if only.is_some() && written == 0 {
        return Err(HostError::Refused(
            "that agent does not reach this account".to_owned(),
        ));
    }
    Ok(written)
}

/// One event in the inbox of each agent that reaches `account` (or of the one in `only`, when it
/// is one of them), in `thread` when there is one.
async fn write(
    db: &Database,
    ctx: &TenantCtx,
    account: &ConnectorAccountId,
    (only, thread): (Option<&jian_store::AgentId>, Option<&jian_store::ThreadId>),
    (kind, payload, key): (&str, &Value, Option<String>),
) -> Result<usize, HostError> {
    let agents = db
        .connector_account_agents(ctx, account)
        .await
        .map_err(failed)?;
    let mut written = 0;
    for agent in agents
        .iter()
        .filter(|agent| only.is_none_or(|one| one == *agent))
    {
        db.add_event(
            ctx,
            agent,
            NewEvent {
                kind: kind.to_owned(),
                thread: thread.cloned(),
                payload: payload.clone(),
                available_ms: system_now_ms(),
                key: key.clone(),
            },
        )
        .await
        .map_err(failed)?;
        written += 1;
    }
    Ok(written)
}

/// Sends a plugin's request: `http` and `https` only, and an answer cut at
/// [`MAX_RESPONSE_BYTES`]. The error never carries the request's headers or address query.
/// Without `allow_internal` an address written as a private IP is refused here; a name is
/// refused by the client's resolver (see [`crate::channels::outbound`]).
pub(crate) async fn send(
    client: &reqwest::Client,
    request: HttpRequest,
    allow_internal: bool,
) -> Result<HttpResponse, HostError> {
    let url = url::Url::parse(&request.url)
        .map_err(|_| HostError::Refused("the address is not a URL".to_owned()))?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err(HostError::Refused(
            "only http and https addresses are allowed".to_owned(),
        ));
    }
    if !allow_internal {
        crate::channels::outbound::check_literal(&url)?;
    }
    let method = reqwest::Method::from_bytes(request.method.as_bytes())
        .map_err(|_| HostError::Refused("the method is not an HTTP method".to_owned()))?;
    let mut builder = client.request(method, url);
    for (name, value) in &request.headers {
        builder = builder.header(name, value);
    }
    if let Some(body) = request.body {
        builder = builder.body(body);
    }
    let mut response = builder
        .send()
        .await
        .map_err(|error| failed(describe(error)))?;
    let status = response.status().as_u16();
    let headers = response
        .headers()
        .iter()
        .filter_map(|(name, value)| Some((name.to_string(), value.to_str().ok()?.to_owned())))
        .collect();
    let mut body = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|error| failed(describe(error)))?
    {
        let room = MAX_RESPONSE_BYTES - body.len();
        body.extend_from_slice(&chunk[..chunk.len().min(room)]);
        if body.len() >= MAX_RESPONSE_BYTES {
            break;
        }
    }
    Ok(HttpResponse {
        status,
        headers,
        body,
    })
}

/// Sends a request that may reach only a public host over https, in every edition: what the
/// plugin asks for an address a marketplace plugin gave rather than the owner. It goes through a
/// client that resolves public addresses only and follows no redirect, so the rule holds for a
/// name as for an IP (see [`crate::channels::outbound`]).
pub(crate) async fn send_public(request: HttpRequest) -> Result<HttpResponse, HostError> {
    static PUBLIC: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    let https = url::Url::parse(&request.url).is_ok_and(|url| url.scheme() == "https");
    if !https {
        return Err(HostError::Refused(
            "a plugin's server is reached over https only".to_owned(),
        ));
    }
    let client = PUBLIC.get_or_init(|| crate::channels::outbound::client(false, HTTP_TIMEOUT));
    send(client, request, false).await
}

/// What went wrong with a request, with its causes (a DNS answer, a refused connection) and no
/// address: a request error carries the URL, and a URL may carry a token in its query.
fn describe(error: reqwest::Error) -> String {
    let error = error.without_url();
    let mut text = error.to_string();
    let mut cause = std::error::Error::source(&error);
    while let Some(next) = cause {
        text.push_str(": ");
        text.push_str(&next.to_string());
        cause = next.source();
    }
    text
}
