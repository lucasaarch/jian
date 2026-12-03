//! The relay's side of Linear against a scripted Linear on a local port: never the real one.

#![cfg(feature = "relay")]
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex};

use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::routing::post;
use axum::{Form, Json, Router};
use jian_plugin_linear::relay::{CLIENT_ID, CLIENT_SECRET, LinearRelay};
use jian_protocol::relay::token::TokenPair;
use jian_relay::{
    ExchangeRequest, Provider, ProviderApp, ProviderCtx, RelayError, Secret, StartRequest,
};
use serde_json::{Value, json};

const REDIRECT: &str = "https://relay.example/v1/callback/linear";
const VERIFIER: &str = "a-synthetic-pkce-verifier-of-enough-length-0123456789";
const CHALLENGE: &str = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";

/// What the scripted Linear was sent.
#[derive(Default)]
struct Seen {
    forms: Mutex<Vec<HashMap<String, String>>>,
    bearers: Mutex<Vec<String>>,
}

/// The token endpoint: code `good` and refresh token `rt-good` work, `no-org` gives a token that
/// cannot read its organization, `rt-broken` meets a failing server, the rest is `invalid_grant`.
async fn token(
    State(seen): State<Arc<Seen>>,
    Form(form): Form<HashMap<String, String>>,
) -> (StatusCode, Json<Value>) {
    seen.forms.lock().unwrap().push(form.clone());
    let issued = |access: &str, refresh: &str| {
        (
            StatusCode::OK,
            Json(json!({ "access_token": access, "refresh_token": refresh, "expires_in": 3600 })),
        )
    };
    match (
        form["grant_type"].as_str(),
        form.get("code"),
        form.get("refresh_token"),
    ) {
        ("authorization_code", Some(code), _) if code == "good" => {
            issued("lin-access", "lin-refresh")
        }
        ("authorization_code", Some(code), _) if code == "no-org" => issued("lin-no-org", "x"),
        ("refresh_token", _, Some(token)) if token == "rt-good" => {
            issued("lin-access-2", "lin-refresh-2")
        }
        ("refresh_token", _, Some(token)) if token == "rt-broken" => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": "server_error" })),
        ),
        _ => (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "invalid_grant", "error_description": "echoes the code" })),
        ),
    }
}

async fn graphql(State(seen): State<Arc<Seen>>, headers: HeaderMap) -> Json<Value> {
    let bearer = headers["authorization"].to_str().unwrap().to_owned();
    seen.bearers.lock().unwrap().push(bearer.clone());
    if bearer == "Bearer lin-access" {
        Json(json!({ "data": { "organization": {
            "id": "4b0e7c1d-0000-4000-8000-00000000000a", "name": "Example Org", "urlKey": "example"
        } } }))
    } else {
        Json(json!({ "errors": [{ "message": "not authorized" }] }))
    }
}

async fn linear() -> (LinearRelay, Arc<Seen>) {
    let seen = Arc::new(Seen::default());
    let app = Router::new()
        .route("/oauth/token", post(token))
        .route("/graphql", post(graphql))
        .with_state(seen.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await });
    (LinearRelay::new().with_bases(&base, &base), seen)
}

fn app() -> ProviderApp {
    let mut config = json!({});
    config[CLIENT_ID] = json!("synthetic-client");
    ProviderApp {
        config,
        secrets: BTreeMap::from([(
            CLIENT_SECRET.to_owned(),
            Secret::new("synthetic-linear-secret"),
        )]),
    }
}

fn http() -> reqwest::Client {
    let _ = rustls::crypto::ring::default_provider().install_default();
    reqwest::Client::new()
}

async fn exchange(
    linear: &LinearRelay,
    query: &[(String, String)],
) -> Result<jian_relay::Exchange, RelayError> {
    let (http, app) = (http(), app());
    let ctx = ProviderCtx {
        http: &http,
        app: &app,
        public_origin: "https://relay.example",
    };
    linear
        .exchange(
            &ctx,
            ExchangeRequest {
                query,
                code_verifier: VERIFIER,
                redirect_uri: REDIRECT,
                params: None,
            },
        )
        .await
}

async fn refresh(linear: &LinearRelay, token: &str) -> Result<TokenPair, RelayError> {
    let (http, app) = (http(), app());
    let ctx = ProviderCtx {
        http: &http,
        app: &app,
        public_origin: "https://relay.example",
    };
    linear.refresh(&ctx, &Secret::new(token)).await
}

fn code(code: &str) -> Vec<(String, String)> {
    vec![("code".to_owned(), code.to_owned())]
}

#[test]
fn the_authorize_url_asks_for_pkce_and_carries_the_state() {
    let (http, app) = (http(), app());
    let ctx = ProviderCtx {
        http: &http,
        app: &app,
        public_origin: "https://relay.example",
    };
    let params = json!({ "actorApp": true });
    let url = LinearRelay::new()
        .authorize_url(
            &ctx,
            &StartRequest {
                state: "signed.state",
                code_challenge: CHALLENGE,
                redirect_uri: REDIRECT,
                params: Some(&params),
            },
        )
        .unwrap();

    assert!(url.starts_with("https://linear.app/oauth/authorize?"));
    let url = url::Url::parse(&url).unwrap();
    let query: HashMap<_, _> = url.query_pairs().into_owned().collect();
    assert_eq!(query["client_id"], "synthetic-client");
    assert_eq!(query["redirect_uri"], REDIRECT);
    assert_eq!(query["state"], "signed.state");
    assert_eq!(query["code_challenge"], CHALLENGE);
    assert_eq!(query["code_challenge_method"], "S256");
    assert_eq!(query["actor"], "app");
    assert!(query["scope"].contains("app:assignable"));
    assert!(!url.as_str().contains("synthetic-linear-secret"));
}

#[tokio::test]
async fn an_exchange_binds_the_organization_its_token_reads() {
    let (linear, seen) = linear().await;

    let exchange = exchange(&linear, &code("good")).await.unwrap();

    assert_eq!(exchange.external.id, "4b0e7c1d-0000-4000-8000-00000000000a");
    assert_eq!(exchange.external.label.as_deref(), Some("Example Org"));
    let tokens = exchange.tokens.unwrap();
    assert_eq!(tokens.access_token, "lin-access");
    assert_eq!(tokens.refresh_token.as_deref(), Some("lin-refresh"));
    assert!(tokens.expires_at.is_some());
    let form = seen.forms.lock().unwrap()[0].clone();
    assert_eq!(form["client_id"], "synthetic-client");
    assert_eq!(form["client_secret"], "synthetic-linear-secret");
    assert_eq!(form["code_verifier"], VERIFIER);
    assert_eq!(form["redirect_uri"], REDIRECT);
    assert_eq!(*seen.bearers.lock().unwrap(), ["Bearer lin-access"]);
}

#[tokio::test]
async fn a_code_linear_refuses_or_a_declined_sign_in_proves_nothing() {
    let (linear, _) = linear().await;

    assert!(matches!(
        exchange(&linear, &code("refused")).await,
        Err(RelayError::AccessNotProven)
    ));
    let declined = vec![("error".to_owned(), "access_denied".to_owned())];
    assert!(matches!(
        exchange(&linear, &declined).await,
        Err(RelayError::AccessNotProven)
    ));
}

#[tokio::test]
async fn a_token_that_cannot_name_its_organization_proves_nothing() {
    let (linear, _) = linear().await;

    assert!(matches!(
        exchange(&linear, &code("no-org")).await,
        Err(RelayError::AccessNotProven)
    ));
}

#[tokio::test]
async fn refresh_with_an_invalid_token_answers_refresh_invalid() {
    let (linear, seen) = linear().await;

    assert!(matches!(
        refresh(&linear, "rt-spent").await,
        Err(RelayError::RefreshInvalid)
    ));
    // A failing Linear is not the token's fault: the gateway keeps its pair and retries.
    assert!(matches!(
        refresh(&linear, "rt-broken").await,
        Err(RelayError::Provider { .. })
    ));
    let pair = refresh(&linear, "rt-good").await.unwrap();
    assert_eq!(pair.access_token, "lin-access-2");
    assert_eq!(pair.refresh_token.as_deref(), Some("lin-refresh-2"));
    let form = seen.forms.lock().unwrap()[2].clone();
    assert_eq!(form["client_secret"], "synthetic-linear-secret");
}
