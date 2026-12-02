//! Slack as a registrable channel: its workspace install (OAuth) and the one Events API URL
//! shared by every workspace the app is installed in.
//!
//! The gateway holds no Slack knowledge. It asks this provider for the address to send a person
//! to, hands back what Slack returned, and queues what the shared webhook verifies, once per
//! account linked to the workspace the event is for.

use std::sync::Arc;

use futures_util::future::BoxFuture;
use jian_channel_api::{
    Channel, ChannelConnect, ChannelError, ChannelInstall, ChannelKind, ChannelProvider,
    ChannelSpec, ChannelWebhook, ConnectFinish, ConnectStart, IngressSpec, MAX_WEBHOOK_BODY,
    SessionStore, Started, WebhookDelivery, WebhookOutcome, WebhookRequest,
};
use serde_json::{Value, json};
use zeroize::Zeroizing;

use crate::{KIND, SlackConfig};

/// The most a queued event may weigh once repackaged.
const MAX_EVENT_BYTES: usize = 60 * 1024;
const TIMESTAMP_HEADER: &str = "x-slack-request-timestamp";
const SIGNATURE_HEADER: &str = "x-slack-signature";

/// The Slack channel: configured with the app's credentials, or inert without them.
pub struct SlackProvider {
    spec: ChannelSpec,
    config: Option<SlackConfig>,
    connect: SlackConnect,
    webhook: SlackWebhook,
}

impl SlackProvider {
    /// The provider for the Slack app `config` describes, or one that answers "not configured"
    /// to everything when there is none.
    #[must_use]
    pub fn new(config: Option<SlackConfig>) -> Self {
        let mut spec = ChannelSpec::new(ChannelKind::new(KIND));
        // A workspace holds the app once, but a person may install it in several workspaces and
        // several Jian accounts may hold the same workspace: its events fan out.
        spec.multi_account = true;
        spec.ingress = IngressSpec {
            secret_header: None,
            webhook_headers: vec![TIMESTAMP_HEADER.to_owned(), SIGNATURE_HEADER.to_owned()],
        };
        Self {
            spec,
            connect: SlackConnect(config.clone()),
            webhook: SlackWebhook(config.clone()),
            config,
        }
    }
}

impl ChannelProvider for SlackProvider {
    fn spec(&self) -> &ChannelSpec {
        &self.spec
    }

    fn open(&self, store: Arc<dyn SessionStore>) -> Option<Arc<dyn Channel>> {
        self.config.clone().map(|config| crate::open(store, config))
    }

    fn connect(&self) -> Option<&dyn ChannelConnect> {
        Some(&self.connect)
    }

    fn webhook(&self) -> Option<&dyn ChannelWebhook> {
        Some(&self.webhook)
    }
}

struct SlackConnect(Option<SlackConfig>);

impl ChannelConnect for SlackConnect {
    fn start(&self, request: ConnectStart) -> BoxFuture<'_, Result<Started, ChannelError>> {
        Box::pin(async move {
            let config = self.0.as_ref().ok_or(ChannelError::NotConfigured)?;
            config
                .install_url(&request.state)
                .map(|open_url| Started { open_url })
                .map_err(|_| ChannelError::NotConfigured)
        })
    }

    fn finish(
        &self,
        request: ConnectFinish,
    ) -> BoxFuture<'_, Result<ChannelInstall, ChannelError>> {
        Box::pin(async move {
            let config = self.0.as_ref().ok_or(ChannelError::NotConfigured)?;
            let code = request
                .code
                .ok_or_else(|| ChannelError::InvalidTarget("Slack returned no code".into()))?;
            let installation = config.exchange_code(&code).await.map_err(|why| {
                if why.contains("invalid authorization code") {
                    ChannelError::InvalidTarget(why.into())
                } else if why.contains("not configured") {
                    ChannelError::NotConfigured
                } else {
                    ChannelError::Transport(why.into())
                }
            })?;
            let entry = |key: &str, value: &str| {
                (key.to_owned(), Zeroizing::new(value.as_bytes().to_vec()))
            };
            Ok(ChannelInstall {
                address: installation.team_id().to_owned(),
                session: vec![
                    entry("token", installation.access_token()),
                    entry("team_id", installation.team_id()),
                    entry("bot_user_id", installation.bot_user_id()),
                ],
            })
        })
    }
}

struct SlackWebhook(Option<SlackConfig>);

impl ChannelWebhook for SlackWebhook {
    fn receive(&self, request: &WebhookRequest) -> Result<WebhookOutcome, ChannelError> {
        if request.body.len() > MAX_WEBHOOK_BODY {
            return Err(ChannelError::TooLarge);
        }
        let config = self.0.as_ref().ok_or(ChannelError::NotConfigured)?;
        let timestamp = request
            .header(TIMESTAMP_HEADER)
            .ok_or(ChannelError::Unauthorized)?;
        let signature = request
            .header(SIGNATURE_HEADER)
            .ok_or(ChannelError::Unauthorized)?;
        if !config.verify_event_signature(timestamp, signature, &request.body) {
            return Err(ChannelError::Unauthorized);
        }
        let payload: Value =
            serde_json::from_slice(&request.body).map_err(|_| ChannelError::Unauthorized)?;
        match payload.get("type").and_then(Value::as_str) {
            Some("url_verification") => {
                let challenge = payload
                    .get("challenge")
                    .and_then(Value::as_str)
                    .filter(|value| value.len() <= 512)
                    .ok_or(ChannelError::Unauthorized)?;
                return Ok(WebhookOutcome::Respond(
                    json!({"challenge": challenge}).to_string(),
                ));
            }
            Some("event_callback") => {}
            _ => return Ok(WebhookOutcome::Ignore),
        }
        let team_id = payload
            .get("team_id")
            .and_then(Value::as_str)
            .filter(|team| valid_team_id(team))
            .ok_or(ChannelError::Unauthorized)?;
        let event_id = payload
            .get("event_id")
            .and_then(Value::as_str)
            .filter(|id| valid_event_id(id))
            .ok_or_else(|| ChannelError::InvalidTarget("Slack event has no usable id".into()))?;
        let event = payload
            .get("event")
            .filter(|event| event.is_object())
            .ok_or(ChannelError::Unauthorized)?;
        let body = json!({"type": "event_callback", "team_id": team_id, "event": event})
            .to_string()
            .into_bytes();
        if body.len() > MAX_EVENT_BYTES {
            return Err(ChannelError::TooLarge);
        }
        Ok(WebhookOutcome::Deliver(WebhookDelivery {
            address: team_id.to_owned(),
            dedup: event_id.to_owned(),
            body,
        }))
    }
}

fn valid_team_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 32
        && value.bytes().all(|byte| byte.is_ascii_alphanumeric())
        && matches!(value.as_bytes().first().copied(), Some(b'T' | b'E'))
}

fn valid_event_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}
