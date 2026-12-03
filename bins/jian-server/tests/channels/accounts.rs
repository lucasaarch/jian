//! What each real channel declares, enforced by the real server: the credential an account takes,
//! and the header Telegram's webhook secret travels in.

use std::sync::{Arc, Mutex};

use axum::extract::{Path, State};
use axum::routing::post;
use axum::{Json, Router};
use jian_channel_api::ChannelRegistry;
use jian_channel_telegram::{TelegramConfig, TelegramProvider};
use jian_server::{PublicUrl, Settings};
use jian_store::ChannelAccountId;
use reqwest::Method;
use serde_json::{Value, json};

use super::support::Gateway;

/// The registry leaves out a channel whose name is ill-formed, without a word, so a channel of
/// this build that went missing would show nowhere else.
#[test]
fn every_channel_of_this_build_is_in_the_registry() {
    assert_eq!(
        jian_server_bin::channels::registry(None).names(),
        ["discord", "slack", "telegram", "whatsapp"]
    );
}

#[tokio::test]
async fn each_channel_takes_the_credential_it_declares() {
    let gateway = Gateway::start(
        jian_server_bin::channels::registry(None),
        Settings::default(),
    )
    .await;
    let admin = gateway.tenants.a.session.clone();
    let agent = gateway.agent(&admin, "pear").await;
    let make = |body: Value| gateway.account(&admin, &agent, body);

    // One account per agent on a channel that does not declare several.
    let (status, whatsapp) =
        make(json!({ "provider": "whatsapp", "ownerAddress": "5511900000001" })).await;
    assert_eq!(status, 201, "{whatsapp}");
    assert_eq!(make(json!({ "provider": "whatsapp" })).await.0, 409);
    // A channel that declares no credential takes none.
    assert_eq!(
        make(json!({ "provider": "slack", "token": "1:TOKEN" }))
            .await
            .0,
        400
    );
    assert_eq!(
        make(json!({ "provider": "whatsapp", "token": "1:TOKEN" }))
            .await
            .0,
        400
    );
    // A channel the gateway does not carry.
    assert_eq!(make(json!({ "provider": "fax" })).await.0, 400);

    // A bot token is optional for Telegram, and one word.
    assert_eq!(make(json!({ "provider": "telegram" })).await.0, 201);

    // Discord does not work without its token, which is one word, kept in the vault of its tenant.
    assert_eq!(make(json!({ "provider": "discord" })).await.0, 400);
    assert_eq!(
        make(json!({ "provider": "discord", "token": "two words" }))
            .await
            .0,
        400
    );
    let (status, discord) =
        make(json!({ "provider": "discord", "token": "synthetic.discord.token" })).await;
    assert_eq!(status, 201, "{discord}");
    assert!(!discord.to_string().contains("synthetic.discord.token"));
    let id = ChannelAccountId::new(discord["id"].as_str().unwrap());
    assert_eq!(
        gateway
            .db
            .channel_session(&gateway.tenants.a.ctx, &id, "token")
            .await
            .unwrap()
            .as_deref(),
        Some(b"synthetic.discord.token".as_slice())
    );
    assert!(
        gateway
            .db
            .channel_session(&gateway.tenants.b.ctx, &id, "token")
            .await
            .unwrap()
            .is_none()
    );
    gateway.stop().await;
}

/// A Bot API that answers the calls a connection makes and remembers the webhook it was given.
#[derive(Default)]
struct BotApi {
    webhook: Mutex<Option<Value>>,
}

async fn bot_call(
    State(api): State<Arc<BotApi>>,
    Path((_token, method)): Path<(String, String)>,
    Json(body): Json<Value>,
) -> Json<Value> {
    let result = match method.as_str() {
        "getMe" => json!({ "id": 42, "is_bot": true, "first_name": "Bot" }),
        "setWebhook" => {
            *api.webhook.lock().unwrap() = Some(body);
            json!(true)
        }
        _ => json!(true),
    };
    Json(json!({ "ok": true, "result": result }))
}

#[tokio::test]
async fn telegrams_webhook_enters_only_with_its_secret_in_the_header_it_declared() {
    let api = Arc::new(BotApi::default());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let mock = tokio::spawn({
        let router = Router::new()
            .route("/{token}/{method}", post(bot_call))
            .with_state(api.clone());
        async move { axum::serve(listener, router).await.unwrap() }
    });
    let config = TelegramConfig {
        api_base: base,
        ..TelegramConfig::default()
    };
    let registry = ChannelRegistry::new().with(Arc::new(TelegramProvider::new(config)));
    let settings = Settings {
        public_url: Some(PublicUrl::parse("https://jian.example.test").unwrap()),
        ..Settings::default()
    };
    let gateway = Gateway::start(registry, settings).await;
    let admin = gateway.tenants.a.session.clone();
    let agent = gateway.agent(&admin, "pear").await;
    let (status, made) = gateway
        .account(
            &admin,
            &agent,
            json!({ "provider": "telegram", "token": "1:TOKEN-OF-THE-BOT" }),
        )
        .await;
    assert_eq!(status, 201, "{made}");
    assert!(!made.to_string().contains("TOKEN-OF-THE-BOT"));
    let account = made["id"].as_str().unwrap();

    // The channel was told this workspace's and this account's address, and kept its own secret.
    let mut webhook = None;
    for _ in 0..300 {
        webhook = api.webhook.lock().unwrap().clone();
        if webhook.is_some() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    let webhook = webhook.expect("the bot was given a webhook");
    let tenant = gateway.tenants.a.id.to_string();
    assert_eq!(
        webhook["url"],
        format!("https://jian.example.test/v1/public/channels/{tenant}/{account}/webhook")
    );
    let secret = webhook["secret_token"].as_str().unwrap().to_owned();
    // Wait for the connection to be held before pushing to it.
    for _ in 0..300 {
        if gateway.state.channels.running() == 1 {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }

    let path = format!("/v1/public/channels/{tenant}/{account}/webhook");
    let update = json!({ "update_id": 1 });
    let push = |header: Option<(&str, &str)>, path: &str| {
        let mut request = reqwest::Client::new()
            .request(Method::POST, gateway.url(path))
            .json(&update);
        if let Some((name, value)) = header {
            request = request.header(name, value);
        }
        async move { request.send().await.unwrap().status().as_u16() }
    };
    let header = "x-telegram-bot-api-secret-token";
    assert_eq!(push(Some((header, "wrong")), &path).await, 401);
    assert_eq!(push(None, &path).await, 401);
    // The secret in a header the channel did not declare is no secret.
    assert_eq!(push(Some(("x-other-secret", &secret)), &path).await, 401);
    // The same account id under the other workspace's address is nothing there.
    let theirs = format!(
        "/v1/public/channels/{}/{account}/webhook",
        gateway.tenants.b.id
    );
    assert_eq!(push(Some((header, &secret)), &theirs).await, 404);
    assert_eq!(push(Some((header, &secret)), &path).await, 204);
    mock.abort();
    gateway.stop().await;
}
