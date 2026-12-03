//! The connect flow over HTTP: the relay's router in process, a scripted provider, Postgres.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::sync::Arc;

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use jian_protocol::relay::connect::External;
use jian_protocol::relay::token::{AccessToken, TokenPair};
use jian_protocol::relay::{ProviderId, RefusalCode, RelayRefusal};
use jian_relay::{
    BoxFuture, Clock, Exchange, ExchangeRequest, KeyId, Provider, ProviderApp, ProviderCtx,
    Providers, RelayConfig, RelayError, RelayState, RelayStore, Secret, StartRequest, Webhook,
    WebhookOutcome, router,
};
use jian_testkit::TestDb;
use reqwest::StatusCode;
use serde_json::{Value, json};
use sha2::{Digest as _, Sha256};
use sqlx::{Connection as _, PgConnection};

const SCRATCH: &str = env!("CARGO_TARGET_TMPDIR");
const ORIGIN: &str = "https://home.example";
const PUBLIC: &str = "https://relay.example";

/// A provider whose answers are written here: the code names the organization the person
/// proves, `no-proof` proves nothing, only `rt-good` refreshes, and every external id but
/// `unmintable` gets an access token `mint-{id}`.
struct Scripted;

impl Provider for Scripted {
    fn authorize_url(
        &self,
        _ctx: &ProviderCtx<'_>,
        request: &StartRequest<'_>,
    ) -> Result<String, RelayError> {
        let mut url = url::Url::parse("https://provider.example/authorize").unwrap();
        url.query_pairs_mut()
            .append_pair("state", request.state)
            .append_pair("redirect_uri", request.redirect_uri);
        Ok(url.into())
    }

    fn exchange<'a>(
        &'a self,
        _ctx: &'a ProviderCtx<'a>,
        request: ExchangeRequest<'a>,
    ) -> BoxFuture<'a, Result<Exchange, RelayError>> {
        Box::pin(async move {
            assert_eq!(
                request.redirect_uri,
                format!("{PUBLIC}/v1/callback/scripted")
            );
            let code = request
                .query
                .iter()
                .find(|(name, _)| name == "code")
                .map(|(_, value)| value.as_str());
            match code {
                Some("no-proof") | None => Err(RelayError::AccessNotProven),
                Some(org) => Ok(Exchange {
                    tokens: Some(TokenPair {
                        access_token: format!("at-{org}"),
                        refresh_token: Some(format!("rt-{org}")),
                        expires_at: None,
                    }),
                    external: External {
                        id: org.to_owned(),
                        label: Some("Example Org".to_owned()),
                        data: Value::Null,
                    },
                }),
            }
        })
    }

    fn refresh<'a>(
        &'a self,
        _ctx: &'a ProviderCtx<'a>,
        refresh_token: &'a Secret,
    ) -> BoxFuture<'a, Result<TokenPair, RelayError>> {
        Box::pin(async move {
            if refresh_token.expose() == "rt-good" {
                Ok(TokenPair {
                    access_token: "at-fresh".to_owned(),
                    refresh_token: Some("rt-fresh".to_owned()),
                    expires_at: Some(1),
                })
            } else {
                Err(RelayError::RefreshInvalid)
            }
        })
    }

    fn mint_access<'a>(
        &'a self,
        _ctx: &'a ProviderCtx<'a>,
        external_id: &'a str,
    ) -> BoxFuture<'a, Result<AccessToken, RelayError>> {
        Box::pin(async move {
            if external_id == "unmintable" {
                return Err(RelayError::Unsupported {
                    operation: "minting access tokens",
                });
            }
            Ok(AccessToken {
                token: format!("mint-{external_id}"),
                expires_at: 1_800_003_600,
            })
        })
    }

    fn verify_webhook(
        &self,
        _ctx: &ProviderCtx<'_>,
        _webhook: &Webhook<'_>,
    ) -> Result<WebhookOutcome, RelayError> {
        Err(RelayError::WebhookRefused("not in these tests".to_owned()))
    }
}

struct Relay {
    db: TestDb,
    store: RelayStore,
    clock: Clock,
    base: String,
    http: reqwest::Client,
    key_id: KeyId,
    key: Secret,
}

impl Relay {
    async fn start() -> Self {
        let _ = rustls::crypto::ring::default_provider().install_default();
        let db = TestDb::start(SCRATCH).await;
        let store = RelayStore::connect(&db.url, 4).await.unwrap();
        store.migrate().await.unwrap();
        let (key_id, key) = store.issue_key("home", ORIGIN).await.unwrap();
        let clock = Clock::manual(1_800_000_000);
        let config = RelayConfig {
            database_url: db.url.clone(),
            max_connections: 4,
            public_origin: format!("{PUBLIC}/"),
            state_secret: Secret::new("synthetic-state-secret"),
            providers: Providers::new().with(
                ProviderId::try_from("scripted").unwrap(),
                Arc::new(Scripted),
                ProviderApp::default(),
            ),
        };
        let state = RelayState::new(config, store.clone(), reqwest::Client::new(), clock.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, router(state)).await });
        let http = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap();
        Self {
            db,
            store,
            clock,
            base,
            http,
            key_id,
            key,
        }
    }

    async fn post(&self, key: &Secret, path: &str, body: Value) -> reqwest::Response {
        self.http
            .post(format!("{}{path}", self.base))
            .bearer_auth(key.expose())
            .json(&body)
            .send()
            .await
            .unwrap()
    }

    async fn start_sign_in(
        &self,
        key: &Secret,
        tenant: &str,
        verifier: &str,
        return_to: &str,
    ) -> reqwest::Response {
        self.post(
            key,
            "/v1/connect/scripted/start",
            json!({
                "tenant": tenant,
                "accountRef": format!("acct-{tenant}"),
                "codeChallenge": challenge(verifier),
                "returnTo": return_to,
            }),
        )
        .await
    }

    /// The state the authorize URL of a started sign-in carries.
    async fn state_of(&self, key: &Secret, tenant: &str, verifier: &str) -> String {
        let answer: Value = self
            .start_sign_in(key, tenant, verifier, &format!("{ORIGIN}/back"))
            .await
            .json()
            .await
            .unwrap();
        let url = url::Url::parse(answer["authorizeUrl"].as_str().unwrap()).unwrap();
        url.query_pairs()
            .find(|(name, _)| name == "state")
            .unwrap()
            .1
            .into_owned()
    }

    async fn callback(&self, state: &str, code: &str) -> reqwest::Response {
        let mut url = url::Url::parse(&format!("{}/v1/callback/scripted", self.base)).unwrap();
        url.query_pairs_mut()
            .append_pair("code", code)
            .append_pair("state", state);
        self.http.get(url).send().await.unwrap()
    }

    /// A whole sign-in up to the browser's return: the handle the gateway gets.
    async fn sign_in(&self, tenant: &str, code: &str, verifier: &str) -> String {
        let state = self.state_of(&self.key, tenant, verifier).await;
        let landed = self.callback(&state, code).await;
        assert_eq!(landed.status(), StatusCode::SEE_OTHER);
        let location = landed.headers()["location"].to_str().unwrap();
        let back = url::Url::parse(location).unwrap();
        assert_eq!(back.origin().ascii_serialization(), ORIGIN);
        assert_eq!(back.path(), "/back");
        back.query_pairs()
            .find(|(name, _)| name == "handle")
            .unwrap()
            .1
            .into_owned()
    }

    async fn exchange(&self, key: &Secret, handle: &str, verifier: &str) -> reqwest::Response {
        self.post(
            key,
            "/v1/connect/scripted/exchange",
            json!({ "handle": handle, "codeVerifier": verifier }),
        )
        .await
    }

    async fn unbind(&self, key: &Secret, tenant: &str, external_id: &str) -> reqwest::Response {
        self.post(
            key,
            "/v1/connect/scripted/unbind",
            json!({ "tenant": tenant, "externalId": external_id }),
        )
        .await
    }

    async fn refresh(&self, key: &Secret, token: &str) -> reqwest::Response {
        self.post(
            key,
            "/v1/token/scripted/refresh",
            json!({ "refreshToken": token }),
        )
        .await
    }

    async fn access(&self, key: &Secret, tenant: &str, external_id: &str) -> reqwest::Response {
        self.post(
            key,
            "/v1/token/scripted/access",
            json!({ "tenant": tenant, "externalId": external_id }),
        )
        .await
    }

    /// (tenant, external id) of every binding of the key, oldest first.
    async fn bindings(&self, key: &KeyId) -> Vec<(String, String)> {
        self.store
            .list_bindings(key)
            .await
            .unwrap()
            .into_iter()
            .map(|binding| (binding.tenant, binding.external_id))
            .collect()
    }

    /// Every row of every relay table, as text.
    async fn dump(&self) -> String {
        let mut conn = PgConnection::connect(self.db.url.expose()).await.unwrap();
        let text: Option<String> = sqlx::query_scalar(
            "SELECT string_agg(row, ' ') FROM ( \
             SELECT k::text AS row FROM relay.keys k \
             UNION ALL SELECT b::text FROM relay.bindings b \
             UNION ALL SELECT h::text FROM relay.handles h) rows",
        )
        .fetch_one(&mut conn)
        .await
        .unwrap();
        conn.close().await.unwrap();
        text.unwrap_or_default()
    }
}

const NONE: [(String, String); 0] = [];

fn challenge(verifier: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}

const VERIFIER: &str = "a-synthetic-pkce-verifier-of-enough-length-0123456789";

async fn refusal(response: reqwest::Response) -> (StatusCode, RefusalCode) {
    let status = response.status();
    let body: RelayRefusal = response.json().await.unwrap();
    (status, body.code)
}

#[tokio::test]
async fn start_signs_a_state_bound_to_key_tenant_account_ref_and_challenge() {
    let relay = Relay::start().await;

    let state = relay.state_of(&relay.key, "tenant-a", VERIFIER).await;

    let (payload, _tag) = state.split_once('.').unwrap();
    let said: Value = serde_json::from_slice(&URL_SAFE_NO_PAD.decode(payload).unwrap()).unwrap();
    assert_eq!(said["key"], relay.key_id.as_str());
    assert_eq!(said["tenant"], "tenant-a");
    assert_eq!(said["accountRef"], "acct-tenant-a");
    assert_eq!(said["challenge"], challenge(VERIFIER));

    // Moved to another tenant, the payload no longer matches its tag.
    let mut forged = said.clone();
    forged["tenant"] = json!("tenant-b");
    let forged_payload = URL_SAFE_NO_PAD.encode(serde_json::to_vec(&forged).unwrap());
    let (_, tag) = state.split_once('.').unwrap();
    let moved = relay
        .callback(&format!("{forged_payload}.{tag}"), "org-1")
        .await;
    assert_eq!(moved.status(), StatusCode::BAD_REQUEST);
    // Signed with another secret, it is not the relay's.
    let other = ring::hmac::Key::new(ring::hmac::HMAC_SHA256, b"another-secret");
    let tag = URL_SAFE_NO_PAD.encode(ring::hmac::sign(&other, forged_payload.as_bytes()));
    let resigned = relay
        .callback(&format!("{forged_payload}.{tag}"), "org-1")
        .await;
    assert_eq!(resigned.status(), StatusCode::BAD_REQUEST);
    // Too late, it is refused too.
    relay.clock.advance(11 * 60);
    assert_eq!(
        relay.callback(&state, "org-1").await.status(),
        StatusCode::BAD_REQUEST
    );
    relay.clock.advance(-11 * 60);

    // The genuine state lands, and its handle is the starting key's only.
    let landed = relay.callback(&state, "org-1").await;
    assert_eq!(landed.status(), StatusCode::SEE_OTHER);
    let back = url::Url::parse(landed.headers()["location"].to_str().unwrap()).unwrap();
    let handle = back
        .query_pairs()
        .find(|(name, _)| name == "handle")
        .unwrap()
        .1
        .into_owned();
    let (stranger_id, stranger) = relay.store.issue_key("other", ORIGIN).await.unwrap();
    let (status, code) = refusal(relay.exchange(&stranger, &handle, VERIFIER).await).await;
    assert_eq!(
        (status, code),
        (StatusCode::GONE, RefusalCode::HandleExpired)
    );

    let bound = relay.exchange(&relay.key, &handle, VERIFIER).await;
    assert_eq!(bound.status(), StatusCode::OK);
    assert_eq!(
        relay.bindings(&relay.key_id).await,
        [("tenant-a".to_owned(), "org-1".to_owned())]
    );
    assert_eq!(relay.bindings(&stranger_id).await, NONE);
}

#[tokio::test]
async fn return_to_outside_the_keys_origin_is_refused() {
    let relay = Relay::start().await;

    for outside in [
        "https://evil.example/back",
        "http://home.example/back",
        "https://home.example:8443/back",
        "https://home.example.evil.example/back",
        "https://home.example@evil.example/back",
        "https://someone@home.example/back",
        "https://home.example/back#fragment",
        "not a url",
    ] {
        let response = relay
            .start_sign_in(&relay.key, "tenant-a", VERIFIER, outside)
            .await;
        let (status, code) = refusal(response).await;
        assert_eq!(
            (status, code),
            (StatusCode::BAD_REQUEST, RefusalCode::InvalidReturnTo),
            "{outside}"
        );
    }
    let inside = relay
        .start_sign_in(
            &relay.key,
            "tenant-a",
            VERIFIER,
            &format!("{ORIGIN}/a/b?x=1"),
        )
        .await;
    assert_eq!(inside.status(), StatusCode::OK);

    let no_key = relay
        .http
        .post(format!("{}/v1/connect/scripted/start", relay.base))
        .json(&json!({}))
        .send()
        .await
        .unwrap();
    assert!(no_key.status().is_client_error());
}

#[tokio::test]
async fn a_handle_expires_after_two_minutes_and_works_once() {
    let relay = Relay::start().await;

    let late = relay.sign_in("tenant-a", "org-1", VERIFIER).await;
    relay.clock.advance(121);
    let (status, code) = refusal(relay.exchange(&relay.key, &late, VERIFIER).await).await;
    assert_eq!(
        (status, code),
        (StatusCode::GONE, RefusalCode::HandleExpired)
    );

    let handle = relay.sign_in("tenant-a", "org-1", VERIFIER).await;
    relay.clock.advance(119);
    let first = relay.exchange(&relay.key, &handle, VERIFIER).await;
    assert_eq!(first.status(), StatusCode::OK);
    let answer: Value = first.json().await.unwrap();
    assert_eq!(answer["external"]["id"], "org-1");
    assert_eq!(answer["tokens"]["accessToken"], "at-org-1");

    let (status, code) = refusal(relay.exchange(&relay.key, &handle, VERIFIER).await).await;
    assert_eq!(
        (status, code),
        (StatusCode::GONE, RefusalCode::HandleExpired)
    );
    // Neither the code nor the handle is kept once it is spent or expired.
    let dump = relay.dump().await;
    assert!(
        !dump.contains("org-1\"]"),
        "a code outlived its handle: {dump}"
    );
    assert!(!dump.contains(&handle) && !dump.contains(&late));
}

#[tokio::test]
async fn exchange_with_the_wrong_verifier_is_refused() {
    let relay = Relay::start().await;

    let handle = relay.sign_in("tenant-a", "org-1", VERIFIER).await;
    let (status, code) = refusal(
        relay
            .exchange(
                &relay.key,
                &handle,
                "another-verifier-of-enough-length-0123456789abc",
            )
            .await,
    )
    .await;
    assert_eq!(
        (status, code),
        (StatusCode::GONE, RefusalCode::HandleExpired)
    );

    // A guess spends the handle: the right verifier comes too late.
    let (status, _) = refusal(relay.exchange(&relay.key, &handle, VERIFIER).await).await;
    assert_eq!(status, StatusCode::GONE);
    assert_eq!(relay.bindings(&relay.key_id).await, NONE);
}

#[tokio::test]
async fn two_tenants_bind_the_same_organization_independently() {
    let relay = Relay::start().await;

    for tenant in ["tenant-a", "tenant-b"] {
        let handle = relay.sign_in(tenant, "org-1", VERIFIER).await;
        assert_eq!(
            relay.exchange(&relay.key, &handle, VERIFIER).await.status(),
            StatusCode::OK
        );
    }
    // A second sign-in of a tenant to what it has bound already changes nothing.
    let again = relay.sign_in("tenant-a", "org-1", VERIFIER).await;
    assert_eq!(
        relay.exchange(&relay.key, &again, VERIFIER).await.status(),
        StatusCode::OK
    );

    assert_eq!(
        relay.bindings(&relay.key_id).await,
        [
            ("tenant-a".to_owned(), "org-1".to_owned()),
            ("tenant-b".to_owned(), "org-1".to_owned()),
        ]
    );
}

#[tokio::test]
async fn unbind_by_one_tenant_leaves_the_others_binding() {
    let relay = Relay::start().await;
    for tenant in ["tenant-a", "tenant-b"] {
        let handle = relay.sign_in(tenant, "org-1", VERIFIER).await;
        relay.exchange(&relay.key, &handle, VERIFIER).await;
    }

    let removed = relay.unbind(&relay.key, "tenant-a", "org-1").await;
    assert_eq!(removed.status(), StatusCode::NO_CONTENT);
    assert_eq!(
        relay.bindings(&relay.key_id).await,
        [("tenant-b".to_owned(), "org-1".to_owned())]
    );

    let (status, code) = refusal(relay.unbind(&relay.key, "tenant-a", "org-1").await).await;
    assert_eq!(
        (status, code),
        (StatusCode::NOT_FOUND, RefusalCode::NotBound)
    );
    // Another key cannot unbind this key's tenant, even under the same tenant name.
    let (_, stranger) = relay.store.issue_key("other", ORIGIN).await.unwrap();
    let (status, code) = refusal(relay.unbind(&stranger, "tenant-b", "org-1").await).await;
    assert_eq!(
        (status, code),
        (StatusCode::NOT_FOUND, RefusalCode::NotBound)
    );
    assert_eq!(
        relay.bindings(&relay.key_id).await,
        [("tenant-b".to_owned(), "org-1".to_owned())]
    );
}

#[tokio::test]
async fn an_exchange_that_does_not_prove_access_binds_nothing() {
    let relay = Relay::start().await;

    let handle = relay.sign_in("tenant-a", "no-proof", VERIFIER).await;
    let (status, code) = refusal(relay.exchange(&relay.key, &handle, VERIFIER).await).await;

    assert_eq!(
        (status, code),
        (StatusCode::FORBIDDEN, RefusalCode::AccessNotProven)
    );
    assert_eq!(relay.bindings(&relay.key_id).await, NONE);
}

#[tokio::test]
async fn refresh_with_an_invalid_token_answers_refresh_invalid_and_stores_nothing() {
    let relay = Relay::start().await;
    let (status, code) = refusal(relay.refresh(&relay.key, "rt-spent").await).await;
    assert_eq!(
        (status, code),
        (StatusCode::BAD_REQUEST, RefusalCode::RefreshInvalid)
    );

    let fresh = relay.refresh(&relay.key, "rt-good").await;
    assert_eq!(fresh.status(), StatusCode::OK);
    let pair: Value = fresh.json().await.unwrap();
    assert_eq!(pair["accessToken"], "at-fresh");
    assert_eq!(pair["refreshToken"], "rt-fresh");

    let unauthorized = relay
        .refresh(&Secret::new("jrk_not-a-key"), "rt-good")
        .await;
    assert_eq!(unauthorized.status(), StatusCode::UNAUTHORIZED);

    let dump = relay.dump().await;
    for token in ["rt-spent", "rt-good", "rt-fresh", "at-fresh"] {
        assert!(!dump.contains(token), "{token} is stored");
    }
    let handles: i64 = {
        let mut conn = PgConnection::connect(relay.db.url.expose()).await.unwrap();
        sqlx::query_scalar("SELECT count(*) FROM relay.handles")
            .fetch_one(&mut conn)
            .await
            .unwrap()
    };
    assert_eq!(handles, 0);
    assert_eq!(relay.bindings(&relay.key_id).await, NONE);
}

#[tokio::test]
async fn access_is_minted_only_for_an_external_id_bound_to_the_key_and_tenant() {
    let relay = Relay::start().await;
    let handle = relay.sign_in("tenant-a", "org-1", VERIFIER).await;
    relay.exchange(&relay.key, &handle, VERIFIER).await;

    let minted = relay.access(&relay.key, "tenant-a", "org-1").await;
    assert_eq!(minted.status(), StatusCode::OK);
    let token: Value = minted.json().await.unwrap();
    assert_eq!(token["token"], "mint-org-1");
    assert_eq!(token["expiresAt"], 1_800_003_600);

    // Another tenant of the same key, another external id, and another key under the same
    // tenant name: none is bound, so none gets a token.
    let (_, stranger) = relay.store.issue_key("other", ORIGIN).await.unwrap();
    for (key, tenant, external_id) in [
        (&relay.key, "tenant-b", "org-1"),
        (&relay.key, "tenant-a", "org-2"),
        (&stranger, "tenant-a", "org-1"),
    ] {
        let (status, code) = refusal(relay.access(key, tenant, external_id).await).await;
        assert_eq!(
            (status, code),
            (StatusCode::NOT_FOUND, RefusalCode::NotBound),
            "{tenant} {external_id}"
        );
    }
    let no_key = relay
        .access(&Secret::new("jrk_not-a-key"), "tenant-a", "org-1")
        .await;
    assert_eq!(no_key.status(), StatusCode::UNAUTHORIZED);
    let unknown = relay
        .post(
            &relay.key,
            "/v1/token/nowhere/access",
            json!({ "tenant": "tenant-a", "externalId": "org-1" }),
        )
        .await;
    let (status, code) = refusal(unknown).await;
    assert_eq!(
        (status, code),
        (StatusCode::NOT_FOUND, RefusalCode::UnknownProvider)
    );

    // Unbound, the external id gets no more tokens.
    relay.unbind(&relay.key, "tenant-a", "org-1").await;
    let (status, code) = refusal(relay.access(&relay.key, "tenant-a", "org-1").await).await;
    assert_eq!(
        (status, code),
        (StatusCode::NOT_FOUND, RefusalCode::NotBound)
    );
    assert!(!relay.dump().await.contains("mint-org-1"));
}

#[tokio::test]
async fn access_from_a_provider_that_mints_nothing_answers_not_implemented() {
    let relay = Relay::start().await;
    let handle = relay.sign_in("tenant-a", "unmintable", VERIFIER).await;
    relay.exchange(&relay.key, &handle, VERIFIER).await;

    let answer = relay.access(&relay.key, "tenant-a", "unmintable").await;

    assert_eq!(answer.status(), StatusCode::NOT_IMPLEMENTED);
}
