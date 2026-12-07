//! Webhook deliveries for plugins: one function, [`deliver`], and one job kind,
//! [`PLUGIN_WEBHOOK_KIND`], whose handler calls [`Plugin::handle`]. The gateway knows no provider.
//!
//! Nothing here verifies a signature. A delivery arrives already verified (the relay checks the
//! service's signature and forwards it; see `Verification::Relay`), so the gateway holds no webhook
//! secret. [`deliver`] asks the plugin which of the tenant's accounts the delivery is for
//! (`Plugin::external_id`, matched against the account's `externalId`) and which delivery it is
//! (`Plugin::delivery_id`), and queues one job per account, keyed
//! `{plugin}:{delivery}:{account}`. A service that sends the same delivery twice finds the first
//! job and queues nothing; the same delivery to two tenants is two jobs, each in its own. A
//! suspended account takes no delivery, and a job whose account was suspended since does nothing.
//!
//! The job carries the delivery as it was received: plugin, headers and body. The queue drops the
//! headers and the body the moment the job ends, done or given up on (see `NewJob::bulky`), so a
//! raw body lives only as long as the work on it; the row stays for its key.
//!
//! The headers the plugin gets are [`kept_header`]'s: the content type and the provider's event and
//! delivery headers. Credentials never travel: nothing named like a token, a secret, a signature,
//! a key, a cookie or an authorization.

use std::sync::Arc;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use futures_util::future::BoxFuture;
use jian_plugin_api::{AccountContext, WebhookRequest};
use jian_store::{ConnectorAccountState, Database, NewJob, TenantId};
use serde_json::{Value, json};

use crate::connectors::plugin_host::ServerHost;
use crate::connectors::plugin_tools::{Plugins, scoped};
use crate::{JobContext, JobError, JobHandler};

/// The kind of job that hands a delivery to its plugin.
pub const PLUGIN_WEBHOOK_KIND: &str = "plugin.webhook";

/// The most a delivery's body may be. A larger one is refused whole and nothing is queued.
pub const MAX_DELIVERY_BODY: usize = 5 * 1024 * 1024;

/// The most headers kept of a delivery, and the longest value of one.
const MAX_HEADERS: usize = 16;
const MAX_HEADER_VALUE: usize = 512;

/// The longest delivery id taken from a plugin: it is part of the job's idempotency key.
const MAX_DELIVERY_ID: usize = 100;

/// A delivery the relay verified, as received.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Delivery {
    /// The id of the plugin it is for.
    pub plugin: String,
    /// The headers, names in any case; only `kept_header`'s go on.
    pub headers: Vec<(String, String)>,
    /// The raw body, at most [`MAX_DELIVERY_BODY`] bytes.
    pub body: Vec<u8>,
}

/// What [`deliver`] did.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Delivered {
    /// How many jobs were made now: one per matching account, none for an account that already has
    /// this delivery.
    pub queued: usize,
}

/// Why a delivery was not queued.
#[derive(Debug, thiserror::Error)]
pub enum DeliverError {
    /// The body is over [`MAX_DELIVERY_BODY`].
    #[error("the delivery is larger than {MAX_DELIVERY_BODY} bytes")]
    TooLarge,
    /// This build carries no plugin with that id.
    #[error("no plugin of this build has that id")]
    UnknownPlugin,
    /// The tenant does not exist here.
    #[error("no such workspace")]
    UnknownTenant,
    /// The plugin found no usable id in the delivery, so a repeat could not be told from a new one.
    #[error("the delivery has no usable id")]
    NoDeliveryId,
    /// The store failed; worth asking again.
    #[error("the delivery could not be queued: {0}")]
    Store(String),
}

/// Headers the plugin needs: the content type, and what names an event or a delivery. Never one
/// that could carry a credential, whatever it is called.
fn kept_header(name: &str) -> bool {
    const CREDENTIAL: [&str; 8] = [
        "auth",
        "cookie",
        "token",
        "secret",
        "signature",
        "key",
        "password",
        "credential",
    ];
    let wanted = name == "content-type" || name.contains("event") || name.contains("delivery");
    wanted && !CREDENTIAL.iter().any(|word| name.contains(word))
}

fn kept_headers(headers: Vec<(String, String)>) -> Vec<(String, String)> {
    headers
        .into_iter()
        .map(|(name, value)| (name.to_ascii_lowercase(), value))
        .filter(|(name, value)| kept_header(name) && value.len() <= MAX_HEADER_VALUE)
        .take(MAX_HEADERS)
        .collect()
}

fn usable_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= MAX_DELIVERY_ID && id.bytes().all(|b| b.is_ascii_graphic())
}

/// Queues `delivery` for the accounts of `tenant` that it is for, one `plugin.webhook` job each.
/// Accounts are read inside the tenant, so another tenant's account with the same external id is
/// never reached.
///
/// # Errors
///
/// [`DeliverError`]: the body is too large, the plugin or the tenant is not here, the plugin
/// could not tell which delivery it is, or the store failed. Nothing is queued then (a store
/// failure part way leaves the jobs already made, and asking again queues only the rest).
pub async fn deliver(
    plugins: &Plugins,
    db: &Database,
    tenant: &TenantId,
    delivery: Delivery,
) -> Result<Delivered, DeliverError> {
    if delivery.body.len() > MAX_DELIVERY_BODY {
        return Err(DeliverError::TooLarge);
    }
    let plugin = plugins
        .plugin(&delivery.plugin)
        .ok_or(DeliverError::UnknownPlugin)?;
    // Only a tenant that is not here is unknown: a store that failed, or a tenant whose schema this
    // build does not serve, is worth asking again (the relay sends the event again).
    let ctx = db.tenant(tenant.clone()).await.map_err(|e| match e {
        jian_store::StoreError::TenantNotFound(_) => DeliverError::UnknownTenant,
        other => DeliverError::Store(other.to_string()),
    })?;
    let request = WebhookRequest {
        path: String::new(),
        headers: kept_headers(delivery.headers),
        body: delivery.body,
    };
    let id = plugin
        .delivery_id(&request)
        .filter(|id| usable_id(id))
        .ok_or(DeliverError::NoDeliveryId)?;
    let Some(external) = plugin.external_id(&request) else {
        return Ok(Delivered { queued: 0 });
    };
    let accounts = db
        .plugin_connector_accounts(&ctx, &delivery.plugin)
        .await
        .map_err(|e| DeliverError::Store(e.to_string()))?;
    let body = STANDARD.encode(&request.body);
    let mut queued = 0;
    // A suspended account takes no events: what its service sends meanwhile is dropped, not kept
    // for later.
    for account in accounts.iter().filter(|account| {
        account.state == ConnectorAccountState::Active
            && account.config["externalId"].as_str() == Some(external.as_str())
    }) {
        let payload = json!({
            "plugin": delivery.plugin,
            "delivery": id,
            "account": account.id.as_str(),
            "headers": request.headers,
            "body": body,
        });
        let job = NewJob::new(PLUGIN_WEBHOOK_KIND, payload)
            .idempotent(format!("{}:{id}:{}", delivery.plugin, account.id))
            .bulky(&["headers", "body"]);
        let made = db
            .enqueue_job(&ctx, job)
            .await
            .map_err(|e| DeliverError::Store(e.to_string()))?;
        queued += usize::from(made.created);
    }
    Ok(Delivered { queued })
}

/// Hands a queued delivery to its plugin, for the account the job names, in the tenant the job
/// belongs to.
#[derive(Clone)]
pub struct PluginWebhookHandler {
    plugins: Arc<Plugins>,
}

impl PluginWebhookHandler {
    /// A handler running the plugins of `plugins`, which should be the set [`deliver`] is given.
    #[must_use]
    pub fn new(plugins: Plugins) -> Self {
        Self {
            plugins: Arc::new(plugins),
        }
    }

    async fn run(&self, context: JobContext) -> Result<(), JobError> {
        let JobContext { job, tenant, db } = context;
        let payload = &job.payload;
        let (Some(plugin_id), Some(account_id), Some(body)) = (
            payload["plugin"].as_str(),
            payload["account"].as_str(),
            payload["body"].as_str(),
        ) else {
            return Err(JobError::permanent("the payload is not a delivery"));
        };
        let body = STANDARD
            .decode(body)
            .map_err(|_| JobError::permanent("the body of the delivery is not readable"))?;
        let headers = headers_of(&payload["headers"]);
        let Some(plugin) = self.plugins.plugin(plugin_id) else {
            return Err(JobError::permanent("no plugin of this build has that id"));
        };
        let accounts = db
            .plugin_connector_accounts(&tenant, plugin_id)
            .await
            .map_err(|e| JobError::retry(e.to_string()))?;
        // Deleted or suspended since the delivery came: there is nobody to tell.
        let Some(account) = accounts
            .iter()
            .find(|a| a.id.as_str() == account_id && a.state == ConnectorAccountState::Active)
        else {
            return Ok(());
        };
        let account = scoped(account).account;
        let (http, allow_internal) = self.plugins.outbound();
        let host = ServerHost {
            db: &db,
            ctx: &tenant,
            plugin: plugin.id(),
            account: &account.id,
            http,
            allow_internal,
            registry: self.plugins.registry(),
            relay: self.plugins.relay(),
            held: None,
        };
        let context = AccountContext::new(&host, &account, plugin.permissions());
        let request = WebhookRequest {
            path: String::new(),
            headers,
            body,
        };
        plugin
            .handle(&context, &request)
            .await
            .map_err(|error| JobError::retry(error.0))
    }
}

fn headers_of(value: &Value) -> Vec<(String, String)> {
    value
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|pair| Some((pair[0].as_str()?.to_owned(), pair[1].as_str()?.to_owned())))
        .collect()
}

impl JobHandler for PluginWebhookHandler {
    fn handle(&self, context: JobContext) -> BoxFuture<'_, Result<(), JobError>> {
        Box::pin(self.run(context))
    }
}
