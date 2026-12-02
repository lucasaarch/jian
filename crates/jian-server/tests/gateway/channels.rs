//! A chat account through the routes: it is the workspace's own, an agent has one per channel
//! unless the channel declares several, whoever is signed in to the home pairs or disconnects it
//! and is shown the pairing code, and the code never leaks into an error. Channels are fakes
//! that declare what the real ones do: a credential, a secret header, several accounts.

use std::time::Duration;

#[cfg(feature = "channels")]
use jian_channel_api::fake::FakeChannel;
#[cfg(feature = "channels")]
use jian_channel_api::{ChannelSpec, CredentialSpec, IngressSpec};
use serde_json::{Value, json};

#[cfg(feature = "channels")]
use super::support::{FAKE_KIND, fake_provider, fake_spec, start, unavailable_provider};
use super::support::{Gateway, http_request};

#[cfg(feature = "channels")]
const CODE: &str = "FAKE-CODE";
#[cfg(feature = "channels")]
const QR: &str = "fake-qr";

/// One request as `token`, and the status and JSON body it got. The clock moves on so the
/// rate limit never gets in the way.
pub(super) async fn call(
    gateway: &Gateway,
    method: &str,
    path: &str,
    token: &str,
    body: Option<Value>,
) -> (u16, Value) {
    gateway.clock.advance(Duration::from_secs(1));
    let text = body.map(|b| b.to_string());
    let (status, answer) =
        http_request(gateway.addr, method, path, Some(token), text.as_deref()).await;
    (status, serde_json::from_str(&answer).unwrap_or(Value::Null))
}

/// A workspace agent named `name`, made by `token`, as its id.
pub(super) async fn named_agent(gateway: &Gateway, token: &str, name: &str) -> String {
    let body = json!({ "name": name });
    let (status, made) = call(gateway, "POST", "/v1/agents", token, Some(body)).await;
    assert!(matches!(status, 200 | 201), "{made}");
    made["id"].as_str().unwrap().to_owned()
}

/// A channel that takes a bot-like token, which is optional, and has a push secret header.
#[cfg(feature = "channels")]
pub(super) const TOKEN_KIND: &str = "tokenchat";
/// A channel that does not work without its token.
#[cfg(feature = "channels")]
const STRICT_KIND: &str = "strictchat";
/// A channel that lets an agent hold several accounts, at different addresses.
#[cfg(feature = "channels")]
pub(super) const MANY_KIND: &str = "manychat";

#[cfg(feature = "channels")]
pub(super) fn token_spec(kind: &str, required: bool) -> ChannelSpec {
    let mut spec = fake_spec(kind);
    spec.credential = Some(CredentialSpec {
        label: "bot token".to_owned(),
        required,
    });
    spec.ingress = IngressSpec {
        secret_header: Some("x-fake-secret".to_owned()),
        webhook_headers: Vec::new(),
    };
    spec
}

/// Registers the four kinds, none of which can open a channel yet.
#[cfg(feature = "channels")]
fn register_declarations(gateway: &Gateway) {
    let mut many = fake_spec(MANY_KIND);
    many.multi_account = true;
    for spec in [
        fake_spec(FAKE_KIND),
        token_spec(TOKEN_KIND, false),
        token_spec(STRICT_KIND, true),
        many,
    ] {
        gateway.state.channels.register(unavailable_provider(spec));
    }
}

#[cfg(feature = "channels")]
async fn state_of(gateway: &Gateway, token: &str, id: &str) -> (u16, Value) {
    call(gateway, "GET", &format!("/v1/channels/{id}"), token, None).await
}

#[tokio::test]
#[cfg(feature = "channels")]
async fn a_channel_account_is_the_workspaces_own_and_paired_from_its_home() {
    let (gateway, tenants) = start(jian_server::Settings::default()).await;
    register_declarations(&gateway);
    let admin = tenants.a.session.as_str();
    let member = tenants.a.session.as_str();
    let other = tenants.b.session.as_str();
    let agent = named_agent(&gateway, admin, "pear").await;
    let accounts = format!("/v1/agents/{agent}/channels");
    let plain = json!({ "provider": FAKE_KIND, "ownerAddress": "5511900000001" });

    // Another workspace finds no such agent.
    assert_eq!(
        call(&gateway, "POST", &accounts, other, Some(plain.clone()))
            .await
            .0,
        404
    );
    assert_eq!(call(&gateway, "GET", &accounts, other, None).await.0, 404);
    let bad = json!({ "provider": "fax" });
    assert_eq!(
        call(&gateway, "POST", &accounts, admin, Some(bad)).await.0,
        400
    );

    let (status, made) = call(&gateway, "POST", &accounts, admin, Some(plain.clone())).await;
    assert_eq!(status, 201, "{made}");
    let id = made["id"].as_str().unwrap().to_owned();
    assert_eq!(made["status"], "needs_pairing");
    assert_eq!(made["agentId"], agent.as_str());
    // One account per agent and provider.
    let (status, again) = call(&gateway, "POST", &accounts, admin, Some(plain)).await;
    assert_eq!(status, 409, "{again}");
    // A channel that declares no credential takes none.
    let untokened = json!({ "provider": FAKE_KIND, "token": "1:TOKEN" });
    assert_eq!(
        call(&gateway, "POST", &accounts, admin, Some(untokened))
            .await
            .0,
        400
    );
    let optional = json!({ "provider": TOKEN_KIND });
    assert_eq!(
        call(&gateway, "POST", &accounts, admin, Some(optional))
            .await
            .0,
        201
    );
    // A required credential must be there, and be one word.
    let no_token = json!({ "provider": STRICT_KIND });
    assert_eq!(
        call(&gateway, "POST", &accounts, admin, Some(no_token))
            .await
            .0,
        400
    );
    let two_words = json!({ "provider": STRICT_KIND, "token": "two words" });
    assert_eq!(
        call(&gateway, "POST", &accounts, admin, Some(two_words))
            .await
            .0,
        400
    );
    let strict = json!({ "provider": STRICT_KIND, "token": "synthetic.strict.token" });
    let (status, strict_account) = call(&gateway, "POST", &accounts, admin, Some(strict)).await;
    assert_eq!(status, 201, "{strict_account}");
    let strict_id = strict_account["id"].as_str().unwrap();
    let stored_token = gateway
        .db
        .channel_session(
            &tenants.a.ctx,
            &jian_store::ChannelAccountId::new(strict_id),
            "token",
        )
        .await
        .unwrap();
    assert_eq!(
        stored_token.as_deref(),
        Some(b"synthetic.strict.token".as_slice())
    );
    assert!(
        gateway
            .db
            .channel_session(
                &tenants.b.ctx,
                &jian_store::ChannelAccountId::new(strict_id),
                "token"
            )
            .await
            .unwrap()
            .is_none()
    );

    // A channel that declares several accounts has one per address, not one per agent.
    let many = json!({ "provider": MANY_KIND });
    let (status, many_first) = call(&gateway, "POST", &accounts, admin, Some(many.clone())).await;
    assert_eq!(status, 201, "{many_first}");
    let (status, many_second) = call(&gateway, "POST", &accounts, admin, Some(many)).await;
    assert_eq!(status, 201, "{many_second}");
    let many_first = jian_store::ChannelAccountId::new(many_first["id"].as_str().unwrap());
    let many_second = jian_store::ChannelAccountId::new(many_second["id"].as_str().unwrap());
    assert!(
        gateway
            .db
            .bind_channel_address(&tenants.a.ctx, &many_first, "T-SYNTHETIC-ONE")
            .await
            .unwrap()
    );
    assert!(
        gateway
            .db
            .bind_channel_address(&tenants.a.ctx, &many_second, "T-SYNTHETIC-TWO")
            .await
            .unwrap()
    );
    let (status, many_duplicate) = call(
        &gateway,
        "POST",
        &accounts,
        admin,
        Some(json!({ "provider": MANY_KIND })),
    )
    .await;
    assert_eq!(status, 201, "{many_duplicate}");
    let many_duplicate = jian_store::ChannelAccountId::new(many_duplicate["id"].as_str().unwrap());
    assert!(matches!(
        gateway
            .db
            .bind_channel_address(&tenants.a.ctx, &many_duplicate, "T-SYNTHETIC-ONE")
            .await,
        Err(jian_store::StoreError::Conflict(_))
    ));
    gateway
        .db
        .put_channel_session(
            &tenants.a.ctx,
            &many_first,
            "token",
            b"synthetic.session.one",
        )
        .await
        .unwrap();
    assert_eq!(
        gateway
            .db
            .channel_session(&tenants.a.ctx, &many_first, "token")
            .await
            .unwrap()
            .as_deref(),
        Some(b"synthetic.session.one".as_slice())
    );
    assert!(
        gateway
            .db
            .channel_session(&tenants.b.ctx, &many_first, "token")
            .await
            .unwrap()
            .is_none()
    );
    assert_eq!(
        gateway
            .db
            .channel_accounts_by_address(&tenants.a.ctx, MANY_KIND, "T-SYNTHETIC-ONE")
            .await
            .unwrap()
            .len(),
        1
    );

    let (status, listed) = call(&gateway, "GET", &accounts, member, None).await;
    assert_eq!(status, 200, "{listed}");
    assert_eq!(listed["accounts"].as_array().unwrap().len(), 6);

    // The account is the workspace's: the other one sees nothing, in any route.
    let pairing = format!("/v1/channels/{id}/pairing");
    let disconnect = format!("/v1/channels/{id}/disconnect");
    let qr = json!({ "method": "qr" });
    let forget = json!({ "forget": true });
    assert_eq!(state_of(&gateway, other, &id).await.0, 404);
    assert_eq!(
        call(&gateway, "POST", &pairing, other, Some(qr.clone()))
            .await
            .0,
        404
    );
    assert_eq!(
        call(&gateway, "POST", &disconnect, other, Some(forget.clone()))
            .await
            .0,
        404
    );
    // Whoever is signed in to the home sees the account.
    assert_eq!(state_of(&gateway, member, &id).await.0, 200);

    // This build cannot open the channel yet.
    assert_eq!(
        call(&gateway, "POST", &pairing, admin, Some(qr.clone()))
            .await
            .0,
        501
    );

    // With one, pairing answers at once and the code is shown to the home.
    let fake = FakeChannel::new(jian_channel_api::ChannelKind::new(FAKE_KIND));
    gateway
        .state
        .channels
        .register(fake_provider(fake_spec(FAKE_KIND), &fake));
    let phone = json!({ "method": "code", "phone": "12" });
    let (status, refused) = call(&gateway, "POST", &pairing, admin, Some(phone)).await;
    assert_eq!(status, 400, "{refused}");
    let (status, started) = call(&gateway, "POST", &pairing, admin, Some(qr.clone())).await;
    assert_eq!(status, 202, "{started}");
    let mut shown = Value::Null;
    for _ in 0..200 {
        shown = state_of(&gateway, admin, &id).await.1["pairing"].clone();
        if !shown.is_null() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert_eq!(shown["type"], "qr", "{shown}");
    assert_eq!(shown["payload"], QR);
    let (status, seen) = state_of(&gateway, member, &id).await;
    assert_eq!(status, 200);
    assert_eq!(seen["connection"], "pairing");
    assert_eq!(seen["pairing"]["payload"], QR);

    // Pairing twice is a conflict, and no error carries the code.
    let (status, busy) = call(&gateway, "POST", &pairing, member, Some(qr)).await;
    assert_eq!(status, 409, "{busy}");
    for body in [&refused, &busy] {
        assert!(!body.to_string().contains(QR) && !body.to_string().contains(CODE));
    }

    let (status, closed) = call(&gateway, "POST", &disconnect, admin, Some(forget)).await;
    assert_eq!(status, 200, "{closed}");
    assert_eq!(closed["connection"], "disconnected");
    assert!(closed["pairing"].is_null());
    gateway.state.channels.shutdown().await;
    gateway.stop().await;
}
