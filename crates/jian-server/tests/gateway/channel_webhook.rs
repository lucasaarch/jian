//! A channel's shared webhook, with a fake channel that declares one: the channel verifies the
//! request with only the headers it declared, and what it accepts is queued once per account at
//! the delivery's address, in the tenants that have one, for that tenant's slot owner.
#![cfg(feature = "channel-webhooks")]

use std::net::SocketAddr;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures_util::future::BoxFuture;
use futures_util::stream::BoxStream;
use jian_channel_api::fake::{FakeChannel, FakeProvider};
use jian_channel_api::{
    Channel, ChannelError, ChannelEvent, ChannelKind, ChannelWebhook, ChatId, ConnectionState,
    Disconnect, Group, IngressSpec, MediaRef, OutboundMessage, PairingMethod, Reaction,
    SentMessage, WebhookDelivery, WebhookOutcome, WebhookRequest,
};
use jian_server::{CHANNEL_WEBHOOK_KIND, ChannelWebhookHandler, JobRegistry};
use jian_store::{ChannelAccountId, ChannelStatus};
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

use super::channels::{MANY_KIND, call, named_agent};
use super::support::{Gateway, fake_spec, start};

const KIND: &str = MANY_KIND;
const SIGNATURE: &str = "good-signature";

/// Verifies a header, then reads the body as a small JSON command.
struct Signed;

impl ChannelWebhook for Signed {
    fn receive(&self, request: &WebhookRequest) -> Result<WebhookOutcome, ChannelError> {
        if request.header("x-fake-signature") != Some(SIGNATURE) {
            return Err(ChannelError::Unauthorized);
        }
        // Only declared headers reach the channel.
        assert!(request.header("x-undeclared").is_none());
        let body: Value = serde_json::from_slice(&request.body)
            .map_err(|_| ChannelError::InvalidTarget("not json".into()))?;
        match body["kind"].as_str() {
            Some("handshake") => Ok(WebhookOutcome::Respond(
                json!({"echo": body["value"]}).to_string(),
            )),
            Some("ignore") => Ok(WebhookOutcome::Ignore),
            Some("huge") => Err(ChannelError::TooLarge),
            Some("event") => Ok(WebhookOutcome::Deliver(WebhookDelivery {
                address: body["address"].as_str().unwrap().to_owned(),
                dedup: body["id"].as_str().unwrap().to_owned(),
                body: request.body.clone(),
            })),
            _ => Err(ChannelError::InvalidTarget("unknown".into())),
        }
    }
}

/// A channel that keeps what it was handed through the verified path.
struct Receiving {
    inner: FakeChannel,
    taken: Arc<Mutex<Vec<Vec<u8>>>>,
}

impl Channel for Receiving {
    fn kind(&self) -> ChannelKind {
        self.inner.kind()
    }
    fn state(&self) -> ConnectionState {
        self.inner.state()
    }
    fn connect(&self, method: PairingMethod) -> BoxFuture<'_, Result<(), ChannelError>> {
        self.inner.connect(method)
    }
    fn events(&self) -> BoxStream<'static, ChannelEvent> {
        self.inner.events()
    }
    fn send(&self, message: OutboundMessage) -> BoxFuture<'_, Result<SentMessage, ChannelError>> {
        self.inner.send(message)
    }
    fn react(&self, reaction: Reaction) -> BoxFuture<'_, Result<(), ChannelError>> {
        self.inner.react(reaction)
    }
    fn download(&self, media: &MediaRef) -> BoxFuture<'_, Result<Vec<u8>, ChannelError>> {
        self.inner.download(media)
    }
    fn group(&self, chat: &ChatId) -> BoxFuture<'_, Result<Group, ChannelError>> {
        self.inner.group(chat)
    }
    fn disconnect(&self, how: Disconnect) -> BoxFuture<'_, Result<(), ChannelError>> {
        self.inner.disconnect(how)
    }
    fn receive_verified_push(&self, body: &[u8]) -> BoxFuture<'_, Result<(), ChannelError>> {
        self.taken.lock().unwrap().push(body.to_vec());
        Box::pin(async { Ok(()) })
    }
}

fn register(gateway: &Gateway, taken: &Arc<Mutex<Vec<Vec<u8>>>>) {
    let mut spec = fake_spec(KIND);
    spec.multi_account = true;
    spec.ingress = IngressSpec {
        secret_header: None,
        webhook_headers: vec!["x-fake-signature".to_owned()],
    };
    let taken = taken.clone();
    gateway.state.channels.register(Arc::new(
        FakeProvider::new(spec, move |_| {
            Arc::new(Receiving {
                inner: FakeChannel::new(ChannelKind::new(KIND)),
                taken: taken.clone(),
            }) as Arc<dyn Channel>
        })
        .with_webhook(Arc::new(Signed)),
    ));
}

async fn post(
    addr: SocketAddr,
    kind: &str,
    signature: Option<&str>,
    body: &Value,
) -> (u16, String) {
    let body = body.to_string();
    let signature = signature.map_or_else(String::new, |s| format!("X-Fake-Signature: {s}\r\n"));
    let request = format!(
        "POST /v1/public/channel-events/{kind} HTTP/1.1\r\nHost: test\r\n{signature}\
         X-Undeclared: yes\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\
         Connection: close\r\n\r\n{body}",
        body.len()
    );
    let mut stream = TcpStream::connect(addr).await.unwrap();
    stream.write_all(request.as_bytes()).await.unwrap();
    let mut answer = String::new();
    stream.read_to_string(&mut answer).await.unwrap();
    let status = answer.split(' ').nth(1).unwrap().parse().unwrap();
    let text = answer.split("\r\n\r\n").nth(1).unwrap_or_default();
    (status, text.to_owned())
}

async fn account_at(
    gateway: &Gateway,
    side: &jian_testkit::Side,
    name: &str,
    address: &str,
) -> ChannelAccountId {
    let admin = side.session.as_str();
    let agent = named_agent(gateway, admin, name).await;
    let (status, made) = call(
        gateway,
        "POST",
        &format!("/v1/agents/{agent}/channels"),
        admin,
        Some(json!({ "provider": KIND })),
    )
    .await;
    assert_eq!(status, 201, "{made}");
    let account = ChannelAccountId::new(made["id"].as_str().unwrap());
    assert!(
        gateway
            .db
            .bind_channel_address(&side.ctx, &account, address)
            .await
            .unwrap()
    );
    account
}

fn event(address: &str, id: &str) -> Value {
    json!({"kind": "event", "address": address, "id": id, "text": "hello"})
}

async fn queued(gateway: &Gateway) -> Vec<jian_store::Job> {
    gateway
        .db
        .claim_jobs(
            gateway.instance(),
            &gateway.slots().held(),
            &[CHANNEL_WEBHOOK_KIND.to_owned()],
            10,
            Duration::from_secs(30),
        )
        .await
        .unwrap()
}

#[tokio::test]
async fn the_channel_verifies_before_anything_is_answered_or_queued() {
    let (gateway, _tenants) = start(jian_server::Settings::default()).await;
    register(&gateway, &Arc::default());
    let addr = gateway.addr;

    let handshake = json!({"kind": "handshake", "value": "abc"});
    let (status, text) = post(addr, KIND, Some(SIGNATURE), &handshake).await;
    assert_eq!(status, 200, "{text}");
    assert_eq!(serde_json::from_str::<Value>(&text).unwrap()["echo"], "abc");

    // A wrong or absent signature is a 401 that says nothing more, handshake or event.
    for signature in [Some("bad"), None] {
        assert_eq!(post(addr, KIND, signature, &handshake).await.0, 401);
        assert_eq!(post(addr, KIND, signature, &event("A1", "e1")).await.0, 401);
    }
    assert_eq!(
        post(addr, KIND, Some(SIGNATURE), &json!({"kind": "ignore"}))
            .await
            .0,
        204
    );
    assert_eq!(
        post(addr, KIND, Some(SIGNATURE), &json!({"kind": "huge"}))
            .await
            .0,
        413
    );
    assert_eq!(
        post(addr, KIND, Some(SIGNATURE), &json!({"kind": "other"}))
            .await
            .0,
        400
    );
    // A channel with no shared webhook, or none at all, is nothing here.
    assert_eq!(
        post(addr, "nosuchchat", Some(SIGNATURE), &handshake)
            .await
            .0,
        404
    );
    assert!(queued(&gateway).await.is_empty());
    gateway.stop().await;
}

#[tokio::test]
async fn channel_events_are_queued_only_for_the_tenants_at_that_address() {
    let (gateway, tenants) = start(jian_server::Settings::default()).await;
    register(&gateway, &Arc::default());
    let first = account_at(&gateway, &tenants.a, "first", "A1").await;
    let second = account_at(&gateway, &tenants.a, "second", "A1").await;
    let _elsewhere = account_at(&gateway, &tenants.a, "elsewhere", "A2").await;
    let _theirs = account_at(&gateway, &tenants.b, "theirs", "A2").await;

    let (status, _) = post(gateway.addr, KIND, Some(SIGNATURE), &event("A1", "e1")).await;
    assert_eq!(status, 202);
    // The same delivery again queues nothing new.
    let (status, _) = post(gateway.addr, KIND, Some(SIGNATURE), &event("A1", "e1")).await;
    assert_eq!(status, 202);

    let jobs = queued(&gateway).await;
    assert_eq!(jobs.len(), 2, "{jobs:?}");
    let mut accounts: Vec<&str> = jobs
        .iter()
        .map(|job| job.payload["accountId"].as_str().unwrap())
        .collect();
    accounts.sort_unstable();
    let mut expected = [first.as_str(), second.as_str()];
    expected.sort_unstable();
    assert_eq!(accounts, expected);
    assert!(jobs.iter().all(|job| job.tenant == tenants.a.id));
    gateway.stop().await;
}

#[tokio::test]
async fn a_queued_delivery_reaches_its_accounts_channel() {
    let (gateway, tenants) = start(jian_server::Settings::default()).await;
    let taken: Arc<Mutex<Vec<Vec<u8>>>> = Arc::default();
    register(&gateway, &taken);
    let account = account_at(&gateway, &tenants.a, "pear", "A1").await;
    gateway
        .db
        .set_channel_status(&tenants.a.ctx, &account, ChannelStatus::Connected)
        .await
        .unwrap();
    let runner = gateway
        .run_jobs(JobRegistry::new().register(
            CHANNEL_WEBHOOK_KIND,
            Arc::new(ChannelWebhookHandler::new(gateway.state.channels.clone())),
        ))
        .await;

    let stored = gateway
        .db
        .channel_account(&tenants.a.ctx, &account)
        .await
        .unwrap()
        .unwrap();
    gateway
        .state
        .channels
        .connect(&tenants.a.ctx, &stored, PairingMethod::Resume)
        .unwrap();
    let (status, _) = post(gateway.addr, KIND, Some(SIGNATURE), &event("A1", "e9")).await;
    assert_eq!(status, 202);
    for _ in 0..300 {
        if !taken.lock().unwrap().is_empty() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let taken = taken.lock().unwrap().clone();
    assert_eq!(taken.len(), 1);
    assert_eq!(
        serde_json::from_slice::<Value>(&taken[0]).unwrap()["text"],
        "hello"
    );
    runner
        .shutdown(std::time::Instant::now() + Duration::from_secs(5))
        .await;
    gateway.state.channels.shutdown().await;
    gateway.stop().await;
}
