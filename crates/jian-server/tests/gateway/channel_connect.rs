//! Linking an account through a channel's connect flow, with a fake channel that declares one:
//! the gateway makes the one-time state, the channel makes the address and reads the code, and
//! the account, its address and its session land in the tenant that started it and nowhere else.
#![cfg(feature = "channels")]

use futures_util::future::BoxFuture;
use jian_channel_api::fake::{FakeChannel, FakeProvider};
use jian_channel_api::{
    ChannelConnect, ChannelError, ChannelInstall, ChannelKind, ConnectFinish, ConnectStart, Started,
};
use jian_store::ChannelAccountId;
use serde_json::json;
use std::sync::Arc;

use super::channels::{call, named_agent};
use super::support::{FAKE_KIND, Gateway, fake_provider, fake_spec, http_request, start};

/// The address the fake provider gives the account it installs.
const INSTALLED: &str = "ADDR-ONE";

/// A provider that sends the person to its own page and installs on the code `good`.
struct Idp;

impl ChannelConnect for Idp {
    fn start(&self, request: ConnectStart) -> BoxFuture<'_, Result<Started, ChannelError>> {
        Box::pin(async move {
            Ok(Started {
                open_url: format!("https://idp.example.test/auth?state={}", request.state),
            })
        })
    }

    fn finish(
        &self,
        request: ConnectFinish,
    ) -> BoxFuture<'_, Result<ChannelInstall, ChannelError>> {
        Box::pin(async move {
            match request.code.as_deref() {
                Some("good") => {
                    Ok(ChannelInstall::new(INSTALLED).keeping("token", &b"session-token"[..]))
                }
                Some(_) => Err(ChannelError::Transport("the provider refused".into())),
                None => Err(ChannelError::InvalidTarget("no code".into())),
            }
        })
    }
}

/// A provider that is linked through its connect flow, but whose app is not set up here.
struct Unset;

impl ChannelConnect for Unset {
    fn start(&self, _: ConnectStart) -> BoxFuture<'_, Result<Started, ChannelError>> {
        Box::pin(async { Err(ChannelError::NotConfigured) })
    }

    fn finish(&self, _: ConnectFinish) -> BoxFuture<'_, Result<ChannelInstall, ChannelError>> {
        Box::pin(async { Err(ChannelError::NotConfigured) })
    }
}

const CONNECTING: &str = "connectchat";
const UNSET: &str = "unsetchat";

async fn account(gateway: &Gateway, token: &str, kind: &str) -> String {
    let agent = named_agent(gateway, token, &format!("agent{kind}")).await;
    let (status, made) = call(
        gateway,
        "POST",
        &format!("/v1/agents/{agent}/channels"),
        token,
        Some(json!({ "provider": kind })),
    )
    .await;
    assert_eq!(status, 201, "{made}");
    made["id"].as_str().unwrap().to_owned()
}

fn register(gateway: &Gateway) {
    let fake = FakeChannel::new(ChannelKind::new(CONNECTING));
    gateway.state.channels.register(Arc::new(
        FakeProvider::sharing(fake_spec(CONNECTING), fake).with_connect(Arc::new(Idp)),
    ));
    let unset = FakeChannel::new(ChannelKind::new(UNSET));
    gateway.state.channels.register(Arc::new(
        FakeProvider::sharing(fake_spec(UNSET), unset).with_connect(Arc::new(Unset)),
    ));
    let plain = FakeChannel::new(ChannelKind::new(FAKE_KIND));
    gateway
        .state
        .channels
        .register(fake_provider(fake_spec(FAKE_KIND), &plain));
}

fn state_of(open_url: &str) -> String {
    url::Url::parse(open_url)
        .unwrap()
        .query_pairs()
        .find(|(key, _)| key == "state")
        .map(|(_, value)| value.into_owned())
        .unwrap()
}

async fn callback(gateway: &Gateway, kind: &str, query: &str) -> (u16, String) {
    http_request(
        gateway.addr,
        "GET",
        &format!("/v1/public/channel-callback/{kind}?{query}"),
        None,
        None,
    )
    .await
}

#[tokio::test]
async fn a_channel_without_connect_answers_unsupported() {
    let (gateway, tenants) = start(jian_server::Settings::default()).await;
    register(&gateway);
    let admin = tenants.a.session.as_str();
    let id = account(&gateway, admin, FAKE_KIND).await;
    let (status, body) = call(
        &gateway,
        "POST",
        &format!("/v1/channels/{id}/connect"),
        admin,
        None,
    )
    .await;
    assert_eq!(status, 501, "{body}");
    assert_eq!(body["error"], "unsupported");
    assert_eq!(callback(&gateway, FAKE_KIND, "state=x:y:z").await.0, 501);
    assert_eq!(callback(&gateway, "nosuchchat", "state=x:y:z").await.0, 501);
    gateway.stop().await;
}

#[tokio::test]
async fn connect_for_a_channel_that_is_not_set_up_answers_not_configured() {
    let (gateway, tenants) = start(jian_server::Settings::default()).await;
    register(&gateway);
    let admin = tenants.a.session.as_str();
    let id = account(&gateway, admin, UNSET).await;
    let (status, body) = call(
        &gateway,
        "POST",
        &format!("/v1/channels/{id}/connect"),
        admin,
        None,
    )
    .await;
    assert_eq!(status, 503, "{body}");
    assert_eq!(body["error"], "not_configured");
    gateway.stop().await;
}

#[tokio::test]
async fn connect_installs_an_account_and_keeps_its_session_in_its_tenant() {
    let (gateway, tenants) = start(jian_server::Settings::default()).await;
    register(&gateway);
    let (admin, other) = (tenants.a.session.as_str(), tenants.b.session.as_str());
    let id = account(&gateway, admin, CONNECTING).await;
    let connect = format!("/v1/channels/{id}/connect");

    // Another tenant finds no such account.
    assert_eq!(call(&gateway, "POST", &connect, other, None).await.0, 404);

    let (status, started) = call(&gateway, "POST", &connect, admin, None).await;
    assert_eq!(status, 200, "{started}");
    let state = state_of(started["openUrl"].as_str().unwrap());

    // The wrong state, a state of another account and a refusal at the provider change nothing.
    assert_eq!(
        callback(&gateway, CONNECTING, "code=good&state=").await.0,
        400
    );
    assert_eq!(
        callback(&gateway, CONNECTING, "code=good&state=not-a-state")
            .await
            .0,
        400
    );
    let tampered = format!("{state}x");
    assert_eq!(
        callback(&gateway, CONNECTING, &format!("code=good&state={tampered}"))
            .await
            .0,
        404
    );
    // The state is for this channel only.
    assert_eq!(
        callback(&gateway, FAKE_KIND, &format!("code=good&state={state}"))
            .await
            .0,
        501
    );

    let account_id = ChannelAccountId::new(&id);
    let (status, body) = callback(&gateway, CONNECTING, &format!("code=good&state={state}")).await;
    assert_eq!(status, 200, "{body}");
    let answer: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(answer["address"], INSTALLED);
    assert_eq!(answer["accountId"], id.as_str());

    assert_eq!(
        gateway
            .db
            .channel_session(&tenants.a.ctx, &account_id, "token")
            .await
            .unwrap()
            .as_deref(),
        Some(b"session-token".as_slice())
    );
    assert!(
        gateway
            .db
            .channel_session(&tenants.b.ctx, &account_id, "token")
            .await
            .unwrap()
            .is_none()
    );
    let linked = gateway
        .db
        .channel_account(&tenants.a.ctx, &account_id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(linked.provider_address.as_deref(), Some(INSTALLED));

    // The state worked once.
    assert_eq!(
        callback(&gateway, CONNECTING, &format!("code=good&state={state}"))
            .await
            .0,
        404
    );
    gateway.state.channels.shutdown().await;
    gateway.stop().await;
}

#[tokio::test]
async fn a_declined_or_failed_connect_installs_nothing_and_spends_the_state() {
    let (gateway, tenants) = start(jian_server::Settings::default()).await;
    register(&gateway);
    let admin = tenants.a.session.as_str();
    let id = account(&gateway, admin, CONNECTING).await;
    let connect = format!("/v1/channels/{id}/connect");
    let account_id = ChannelAccountId::new(&id);

    for (query, expected) in [
        ("error=access_denied", 400),
        ("code=refused", 502),
        ("", 400),
    ] {
        let (_, started) = call(&gateway, "POST", &connect, admin, None).await;
        let state = state_of(started["openUrl"].as_str().unwrap());
        let (status, body) =
            callback(&gateway, CONNECTING, &format!("{query}&state={state}")).await;
        assert_eq!(status, expected, "{query}: {body}");
        // Spent, whatever came back.
        assert_eq!(
            callback(&gateway, CONNECTING, &format!("code=good&state={state}"))
                .await
                .0,
            404
        );
        let linked = gateway
            .db
            .channel_account(&tenants.a.ctx, &account_id)
            .await
            .unwrap()
            .unwrap();
        assert!(linked.provider_address.is_none());
    }
    gateway.stop().await;
}

#[tokio::test]
async fn an_expired_connect_state_is_refused_and_spent() {
    let (gateway, tenants) = start(jian_server::Settings::default()).await;
    register(&gateway);
    let admin = tenants.a.session.as_str();
    let id = account(&gateway, admin, CONNECTING).await;
    let (_, started) = call(
        &gateway,
        "POST",
        &format!("/v1/channels/{id}/connect"),
        admin,
        None,
    )
    .await;
    let state = state_of(started["openUrl"].as_str().unwrap());
    let account_id = ChannelAccountId::new(&id);
    // The person came back after the state's ten minutes: the kept state is stamped 11 minutes ago.
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis();
    let eleven_minutes_ago = now - 11 * 60 * 1000;
    gateway
        .db
        .put_channel_session(
            &tenants.a.ctx,
            &account_id,
            "connect_state",
            format!("{eleven_minutes_ago}|{state}").as_bytes(),
        )
        .await
        .unwrap();
    let (status, _) = callback(&gateway, CONNECTING, &format!("code=good&state={state}")).await;
    assert_eq!(status, 404);
    let kept = gateway
        .db
        .channel_session(&tenants.a.ctx, &account_id, "connect_state")
        .await
        .unwrap();
    assert!(kept.is_none(), "an expired state is deleted");
    let linked = gateway
        .db
        .channel_account(&tenants.a.ctx, &account_id)
        .await
        .unwrap()
        .unwrap();
    assert!(linked.provider_address.is_none());
    gateway.stop().await;
}

/// The kept state in a form `stored` makes of the real one and the time now, in milliseconds,
/// then the callback with `presented` made of the real one: the answer, and whether the state is
/// still kept.
async fn call_back_with(
    stored: impl FnOnce(&str, u128) -> String,
    presented: impl FnOnce(&str) -> String,
) -> (u16, bool) {
    let (gateway, tenants) = start(jian_server::Settings::default()).await;
    register(&gateway);
    let admin = tenants.a.session.as_str();
    let id = account(&gateway, admin, CONNECTING).await;
    let (_, started) = call(
        &gateway,
        "POST",
        &format!("/v1/channels/{id}/connect"),
        admin,
        None,
    )
    .await;
    let state = state_of(started["openUrl"].as_str().unwrap());
    let account_id = ChannelAccountId::new(&id);
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis();
    let kept = stored(&state, now);
    gateway
        .db
        .put_channel_session(
            &tenants.a.ctx,
            &account_id,
            "connect_state",
            kept.as_bytes(),
        )
        .await
        .unwrap();
    let (status, _) = callback(
        &gateway,
        CONNECTING,
        &format!("code=good&state={}", presented(&state)),
    )
    .await;
    let still_kept = gateway
        .db
        .channel_session(&tenants.a.ctx, &account_id, "connect_state")
        .await
        .unwrap()
        .is_some();
    gateway.state.channels.shutdown().await;
    gateway.stop().await;
    (status, still_kept)
}

/// A wrong state with the right account and tenant in front of it.
fn wrong(state: &str) -> String {
    format!("{}x", &state[..state.len() - 1])
}

#[tokio::test]
async fn an_expired_state_is_deleted_even_when_a_wrong_one_is_presented() {
    let (status, kept) = call_back_with(
        |state, now| format!("{}|{state}", now - 11 * 60 * 1000),
        wrong,
    )
    .await;
    assert_eq!(status, 404);
    assert!(!kept);
}

#[tokio::test]
async fn a_fresh_state_survives_a_wrong_guess() {
    let (status, kept) = call_back_with(|state, now| format!("{now}|{state}"), wrong).await;
    assert_eq!(status, 404);
    assert!(kept, "a wrong state must not burn the right one");
}

#[tokio::test]
async fn a_state_stamped_in_the_future_is_refused_and_spent() {
    let (status, kept) = call_back_with(
        |state, now| format!("{}|{state}", now + 60 * 1000),
        str::to_owned,
    )
    .await;
    assert_eq!(status, 404);
    assert!(!kept);
}

#[tokio::test]
async fn a_malformed_kept_state_is_refused_and_spent() {
    // A stamp that is no number, and a value with no `|` at all.
    for stored in [
        (|state: &str, _| format!("soon|{state}")) as fn(&str, u128) -> String,
        |state, _| state.to_owned(),
    ] {
        let (status, kept) = call_back_with(stored, str::to_owned).await;
        assert_eq!(status, 404);
        assert!(!kept);
    }
}
