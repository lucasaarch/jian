//! The `Provider` seam, through a provider that exists only here.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::sync::Arc;

use jian_protocol::relay::ProviderId;
use jian_protocol::relay::connect::External;
use jian_protocol::relay::link::UnboundReason;
use jian_relay::{
    BoxFuture, Challenge, Delivery, Exchange, ExchangeRequest, Provider, ProviderApp, ProviderCtx,
    Providers, RelayError, StartRequest, Webhook, WebhookOutcome,
};

/// Signs webhooks with a shared secret in a header, and answers a `ping` body at once.
struct Echo;

impl Provider for Echo {
    fn authorize_url(
        &self,
        ctx: &ProviderCtx<'_>,
        request: &StartRequest<'_>,
    ) -> Result<String, RelayError> {
        Ok(format!(
            "{}/authorize?state={}",
            ctx.public_origin, request.state
        ))
    }

    fn exchange<'a>(
        &'a self,
        _ctx: &'a ProviderCtx<'a>,
        request: ExchangeRequest<'a>,
    ) -> BoxFuture<'a, Result<Exchange, RelayError>> {
        Box::pin(async move {
            let id = request
                .query
                .iter()
                .find(|(name, _)| name == "id")
                .map(|(_, value)| value.clone())
                .ok_or(RelayError::AccessNotProven)?;
            Ok(Exchange {
                tokens: None,
                external: External {
                    id,
                    label: None,
                    data: serde_json::Value::Null,
                },
            })
        })
    }

    fn verify_webhook(
        &self,
        ctx: &ProviderCtx<'_>,
        webhook: &Webhook<'_>,
    ) -> Result<WebhookOutcome, RelayError> {
        let expected = ctx
            .app
            .secrets
            .get("signing")
            .map(jian_store::secrets::Secret::expose);
        let signed = webhook
            .headers
            .iter()
            .any(|(name, value)| name == "x-sig" && Some(value.as_str()) == expected);
        if !signed {
            return Err(RelayError::WebhookRefused("bad signature".into()));
        }
        // Only a signed request gets this far, so a challenge is answered only after it verified.
        Ok(match webhook.body {
            b"ping" => WebhookOutcome::Reply(Challenge {
                status: 200,
                content_type: "text/plain".into(),
                body: b"pong".to_vec(),
            }),
            b"uninstall" => WebhookOutcome::Unbind {
                external_ids: vec!["ext-1".into()],
                reason: UnboundReason::Removed,
            },
            body => WebhookOutcome::Deliver(Delivery {
                external_ids: vec![String::from_utf8_lossy(body).into_owned()],
                delivery_id: None,
            }),
        })
    }
}

/// reqwest is built without a bundled TLS provider: the binary installs one, so a test does.
fn client() -> reqwest::Client {
    let _ = rustls::crypto::ring::default_provider().install_default();
    reqwest::Client::new()
}

fn echo_id() -> ProviderId {
    ProviderId::try_from("echo").unwrap()
}

#[test]
fn the_registry_serves_only_what_is_registered() {
    let providers = Providers::new().with(echo_id(), Arc::new(Echo), ProviderApp::default());

    assert!(providers.get(&echo_id()).is_some());
    assert!(
        providers
            .get(&ProviderId::try_from("other").unwrap())
            .is_none()
    );
}

#[tokio::test]
async fn a_provider_without_refresh_or_minting_says_so() {
    let http = client();
    let app = ProviderApp::default();
    let ctx = ProviderCtx {
        http: &http,
        app: &app,
        public_origin: "https://relay.example",
        now: 0,
    };
    let secret = jian_store::secrets::Secret::new("r");

    assert!(matches!(
        Echo.refresh(&ctx, &secret).await,
        Err(RelayError::Unsupported { .. })
    ));
    assert!(matches!(
        Echo.mint_access(&ctx, "x").await,
        Err(RelayError::Unsupported { .. })
    ));
}

fn with_signing() -> (reqwest::Client, ProviderApp) {
    let mut app = ProviderApp::default();
    app.secrets
        .insert("signing".into(), jian_store::secrets::Secret::new("s3"));
    (client(), app)
}

fn verify(headers: &[(String, String)], body: &[u8]) -> Result<WebhookOutcome, RelayError> {
    let (http, app) = with_signing();
    let ctx = ProviderCtx {
        http: &http,
        app: &app,
        public_origin: "https://relay.example",
        now: 0,
    };
    Echo.verify_webhook(&ctx, &Webhook { headers, body })
}

fn signed() -> [(String, String); 1] {
    [("x-sig".to_owned(), "s3".to_owned())]
}

#[test]
fn a_signed_webhook_names_who_it_is_for() {
    assert_eq!(
        verify(&signed(), b"ext-1").unwrap(),
        WebhookOutcome::Deliver(Delivery {
            external_ids: vec!["ext-1".into()],
            delivery_id: None
        })
    );
}

#[test]
fn an_unsigned_webhook_is_refused() {
    assert!(matches!(
        verify(&[], b"ext-1"),
        Err(RelayError::WebhookRefused(_))
    ));
}

#[test]
fn a_challenge_is_answered_only_when_signed() {
    assert!(matches!(
        verify(&[], b"ping"),
        Err(RelayError::WebhookRefused(_))
    ));
    let WebhookOutcome::Reply(reply) = verify(&signed(), b"ping").unwrap() else {
        panic!("a signed challenge is answered");
    };
    assert_eq!(reply.body, b"pong");
}

#[test]
fn an_uninstall_unbinds_with_a_reason() {
    assert_eq!(
        verify(&signed(), b"uninstall").unwrap(),
        WebhookOutcome::Unbind {
            external_ids: vec!["ext-1".into()],
            reason: UnboundReason::Removed
        }
    );
}
