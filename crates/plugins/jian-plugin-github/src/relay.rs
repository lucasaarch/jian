//! GitHub behind the Jian relay: one GitHub App for every gateway, whose private key only the
//! relay holds. The relay binary registers [`GithubRelay`] under [`GITHUB_ID`]; the relay owns the
//! routes, the signed state, the handles and the bindings.
//!
//! The App is the relay's [`ProviderApp`]: its `config` is
//! `{"appId": "…", "slug": "…", "clientId": "…"}` and its secrets hold [`CLIENT_SECRET`],
//! [`PRIVATE_KEY`] (the App's PEM) and [`WEBHOOK_SECRET`]. No gateway ever sees any of them. The
//! App's webhook URL is the relay's `{public_origin}/v1/webhook/github`. Its registration must have
//! "Request user authorization (OAuth) during installation" on, and its callback URL set to the
//! relay's `{public_origin}/v1/callback/github`: GitHub then returns the browser there with the
//! `installation_id`, a `code` and the relay's `state`.
//!
//! **Proof of access.** Installing an App hands back an `installation_id` in the URL, which anyone
//! can edit. So the relay swaps the `code` for a user-to-server token and asks GitHub which
//! installations that person can see (`GET /user/installations`, every page): only one listed
//! there is bound. The person's token proves this once and is dropped; it is not returned.
//!
//! **Tokens.** [`Provider::mint_access`] signs the App's JWT (RS256, [`jwt::app_jwt`]) and asks
//! GitHub for an installation token, which goes to the gateway and is not kept. The relay has
//! checked that the installation is bound to the caller before it asks.
//!
//! **Deliveries.** [`Provider::verify_webhook`] checks `X-Hub-Signature-256` with the webhook
//! secret and sends a delivery to whoever is bound to its `installation.id`; an installation
//! deleted, suspended or unsuspended changes the bindings instead (see `webhook`).

mod webhook;

use jian_protocol::relay::ProviderId;
use jian_protocol::relay::connect::External;
use jian_protocol::relay::token::AccessToken;
use jian_relay::{
    BoxFuture, Exchange, ExchangeRequest, Provider, ProviderApp, ProviderCtx, RelayError, Secret,
    StartRequest, Webhook, WebhookOutcome,
};
use serde_json::{Value, json};
use url::Url;

use crate::GITHUB_ID;
use crate::config::DEFAULT_API_BASE;
use crate::jwt;
use crate::token::now;

/// The key of the App's numeric id in [`ProviderApp::config`].
pub const APP_ID: &str = "appId";
/// The key of the App's URL name in [`ProviderApp::config`], as in `github.com/apps/{slug}`.
pub const SLUG: &str = "slug";
/// The key of the App's OAuth client id in [`ProviderApp::config`].
pub const CLIENT_ID: &str = "clientId";
/// The name of the App's OAuth client secret in [`ProviderApp::secrets`].
pub const CLIENT_SECRET: &str = "clientSecret";
/// The name of the App's private key, a PEM, in [`ProviderApp::secrets`].
pub const PRIVATE_KEY: &str = "privateKey";
/// The name of the App's webhook secret, which GitHub signs every delivery with, in
/// [`ProviderApp::secrets`].
pub const WEBHOOK_SECRET: &str = "webhookSecret";

/// GitHub's web address: the install page and the OAuth token endpoint.
pub const DEFAULT_WEB_BASE: &str = "https://github.com";

/// The longest code the relay forwards, in bytes.
const CODE_MAX: usize = 2048;
/// `GET /user/installations` page size: GitHub's largest.
const PER_PAGE: usize = 100;
/// The most pages read: ten thousand installations visible to one person is far past any real
/// account, and the bound keeps a hostile answer from looping.
const MAX_PAGES: usize = 100;
/// The token's lifetime when GitHub's answer does not say: GitHub's installation tokens last an
/// hour.
const DEFAULT_LIFETIME: i64 = 3600;

/// GitHub as a relay provider. It keeps no state: every call reads the App from the context.
#[derive(Debug, Clone)]
pub struct GithubRelay {
    api_base: String,
    web_base: String,
}

impl GithubRelay {
    /// GitHub's own addresses, for `app`, which the binary registers beside it. Fails when `app`
    /// lacks an id, slug, client id, client or webhook secret, or its private key cannot sign, so
    /// a wrong setting stops the relay at start and not at the first install or delivery.
    pub fn new(app: &ProviderApp) -> Result<Self, RelayError> {
        if app
            .secrets
            .get(WEBHOOK_SECRET)
            .is_none_or(|secret| secret.expose().is_empty())
        {
            return Err(failed("the relay's GitHub App has no webhook secret"));
        }
        let app = Registration::read(app)?;
        jwt::check_key(app.private_key).map_err(|error| failed(error.to_string()))?;
        Ok(Self {
            api_base: DEFAULT_API_BASE.to_owned(),
            web_base: DEFAULT_WEB_BASE.to_owned(),
        })
    }

    /// Other addresses for the API and the web (install page, OAuth), such as a GitHub Enterprise
    /// server's or a test server's. Given with no trailing slash.
    #[must_use]
    pub fn with_bases(mut self, api_base: impl Into<String>, web_base: impl Into<String>) -> Self {
        self.api_base = api_base.into();
        self.web_base = web_base.into();
        self
    }

    /// Swaps the install's `code` for the person's user-to-server token. `None` when GitHub says
    /// the code is not good (`bad_verification_code`): that proves nothing about the person.
    async fn user_token(
        &self,
        ctx: &ProviderCtx<'_>,
        app: &Registration<'_>,
        code: &str,
        redirect_uri: &str,
    ) -> Result<Option<Secret>, RelayError> {
        let response = ctx
            .http
            .post(format!("{}/login/oauth/access_token", self.web_base))
            .header("accept", "application/json")
            .form(&[
                ("client_id", app.client_id),
                ("client_secret", app.client_secret),
                ("code", code),
                ("redirect_uri", redirect_uri),
            ])
            .send()
            .await
            .map_err(|_| failed("GitHub's token endpoint did not answer"))?;
        let status = response.status().as_u16();
        let body = read_json(response.bytes().await)?;
        if let Some(token) = body["access_token"].as_str().filter(|t| !t.is_empty()) {
            return Ok(Some(Secret::new(token)));
        }
        // GitHub answers a refused code with 200 and an `error`. Only its code is repeated: the
        // description may echo what was sent.
        match body["error"].as_str() {
            Some("bad_verification_code") => Ok(None),
            Some(error) if is_word(error) => Err(failed(format!(
                "GitHub refused the code exchange ({status}, {error})"
            ))),
            _ => Err(failed(format!(
                "GitHub refused the code exchange ({status})"
            ))),
        }
    }

    /// The installation `id` as the person holding `token` sees it: `None` unless
    /// `GET /user/installations` lists it on one of its pages.
    async fn visible_installation(
        &self,
        ctx: &ProviderCtx<'_>,
        token: &Secret,
        id: u64,
    ) -> Result<Option<Value>, RelayError> {
        for page in 1..=MAX_PAGES {
            let mut request = ctx.http.get(format!(
                "{}/user/installations?per_page={PER_PAGE}&page={page}",
                self.api_base
            ));
            for (name, value) in crate::api::headers(token.expose()) {
                request = request.header(name, value);
            }
            let response = request
                .send()
                .await
                .map_err(|_| failed("GitHub's API did not answer"))?;
            let status = response.status();
            if !status.is_success() {
                return Err(failed(format!(
                    "GitHub answered {} to the installations list",
                    status.as_u16()
                )));
            }
            let body = read_json(response.bytes().await)?;
            let Some(installations) = body["installations"].as_array() else {
                return Err(failed("GitHub's installations list has no installations"));
            };
            if let Some(found) = installations.iter().find(|i| i["id"].as_u64() == Some(id)) {
                return Ok(Some(found.clone()));
            }
            if installations.len() < PER_PAGE {
                break;
            }
        }
        Ok(None)
    }
}

impl Provider for GithubRelay {
    fn authorize_url(
        &self,
        ctx: &ProviderCtx<'_>,
        request: &StartRequest<'_>,
    ) -> Result<String, RelayError> {
        // The install page takes no redirect: GitHub returns to the App's registered callback,
        // which must be `request.redirect_uri`. Nor a PKCE challenge: the relay's own check of the
        // verifier at the exchange is what ties the code to the gateway that started.
        let app = Registration::read(ctx.app)?;
        let mut url =
            Url::parse(&self.web_base).map_err(|_| failed("the web address is not a URL"))?;
        url.path_segments_mut()
            .map_err(|()| failed("the web address cannot take a path"))?
            .pop_if_empty()
            .extend(["apps", app.slug, "installations", "new"]);
        url.query_pairs_mut().append_pair("state", request.state);
        Ok(url.into())
    }

    fn exchange<'a>(
        &'a self,
        ctx: &'a ProviderCtx<'a>,
        request: ExchangeRequest<'a>,
    ) -> BoxFuture<'a, Result<Exchange, RelayError>> {
        Box::pin(async move {
            // No code is an install without the person's authorization (or one an organization
            // owner has yet to approve, which has no installation either): nothing to prove with.
            let code = query(request.query, "code")
                .filter(|code| !code.is_empty() && code.len() <= CODE_MAX)
                .ok_or(RelayError::AccessNotProven)?;
            let installation = query(request.query, "installation_id")
                .and_then(numeric_id)
                .ok_or(RelayError::AccessNotProven)?;
            let app = Registration::read(ctx.app)?;
            let token = self
                .user_token(ctx, &app, code, request.redirect_uri)
                .await?
                .ok_or(RelayError::AccessNotProven)?;
            let found = self
                .visible_installation(ctx, &token, installation)
                .await?
                .ok_or(RelayError::AccessNotProven)?;
            let account = &found["account"];
            Ok(Exchange {
                // The person's token is dropped here: the relay mints installation tokens itself.
                tokens: None,
                external: External {
                    id: installation.to_string(),
                    label: account["login"].as_str().map(str::to_owned),
                    data: json!({
                        "accountLogin": account["login"].as_str(),
                        "accountType": account["type"].as_str(),
                    }),
                },
            })
        })
    }

    fn mint_access<'a>(
        &'a self,
        ctx: &'a ProviderCtx<'a>,
        external_id: &'a str,
    ) -> BoxFuture<'a, Result<AccessToken, RelayError>> {
        Box::pin(async move {
            let id = numeric_id(external_id)
                .ok_or_else(|| failed("the external id is not an installation id"))?;
            let app = Registration::read(ctx.app)?;
            let jwt = jwt::app_jwt(app.private_key, app.app_id, now())
                .map_err(|error| failed(error.to_string()))?;
            let mut request = ctx.http.post(format!(
                "{}/app/installations/{id}/access_tokens",
                self.api_base
            ));
            for (name, value) in crate::api::headers(&jwt) {
                request = request.header(name, value);
            }
            let response = request
                .send()
                .await
                .map_err(|_| failed("GitHub's API did not answer"))?;
            let status = response.status().as_u16();
            if status != 201 && status != 200 {
                return Err(failed(format!(
                    "GitHub answered {status} to the installation token request"
                )));
            }
            let body = read_json(response.bytes().await)?;
            let token = body["token"]
                .as_str()
                .filter(|token| !token.is_empty())
                .ok_or_else(|| failed("GitHub's answer has no installation token"))?;
            let expires_at = body["expires_at"]
                .as_str()
                .and_then(|text| text.parse::<jiff::Timestamp>().ok())
                .map_or_else(|| now() + DEFAULT_LIFETIME, jiff::Timestamp::as_second);
            Ok(AccessToken {
                token: token.to_owned(),
                expires_at,
            })
        })
    }

    fn verify_webhook(
        &self,
        ctx: &ProviderCtx<'_>,
        webhook: &Webhook<'_>,
    ) -> Result<WebhookOutcome, RelayError> {
        webhook::outcome(ctx, webhook)
    }

    fn webhook_headers(&self) -> &'static [&'static str] {
        webhook::HEADERS
    }
}

/// The App's settings, read from its [`ProviderApp`].
struct Registration<'a> {
    app_id: &'a str,
    slug: &'a str,
    client_id: &'a str,
    client_secret: &'a str,
    private_key: &'a str,
}

impl<'a> Registration<'a> {
    fn read(app: &'a ProviderApp) -> Result<Self, RelayError> {
        let setting = |key: &str, valid: fn(&str) -> bool, missing: &'static str| {
            app.config[key]
                .as_str()
                .filter(|value| valid(value))
                .ok_or_else(|| failed(missing))
        };
        let secret = |name: &str, missing: &'static str| {
            app.secrets
                .get(name)
                .map(Secret::expose)
                .filter(|value| !value.is_empty())
                .ok_or_else(|| failed(missing))
        };
        Ok(Self {
            // GitHub's ids are numbers; the JWT's `iss` carries this one as text.
            app_id: setting(
                APP_ID,
                |id| numeric_id(id).is_some(),
                "the relay's GitHub App has no numeric app id",
            )?,
            slug: setting(SLUG, is_slug, "the relay's GitHub App has no slug")?,
            client_id: setting(
                CLIENT_ID,
                |id| !id.is_empty(),
                "the relay's GitHub App has no client id",
            )?,
            client_secret: secret(CLIENT_SECRET, "the relay's GitHub App has no client secret")?,
            private_key: secret(PRIVATE_KEY, "the relay's GitHub App has no private key")?,
        })
    }
}

/// The first value of `name` in a redirect's query.
fn query<'q>(query: &'q [(String, String)], name: &str) -> Option<&'q str> {
    query
        .iter()
        .find(|(key, _)| key == name)
        .map(|(_, value)| value.as_str())
}

/// A GitHub id: plain decimal digits, not zero. One spelling per id, so `042` and `42` never make
/// two bindings of one installation.
fn numeric_id(text: &str) -> Option<u64> {
    if text.is_empty() || text.len() > 20 || !text.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    text.parse()
        .ok()
        .filter(|id: &u64| *id > 0 && id.to_string() == text)
}

fn is_slug(text: &str) -> bool {
    !text.is_empty()
        && text.len() <= 100
        && text
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

/// An OAuth error code, safe to repeat in a log.
fn is_word(text: &str) -> bool {
    !text.is_empty()
        && text.len() <= 64
        && text.bytes().all(|b| b.is_ascii_lowercase() || b == b'_')
}

/// A JSON answer, from the bytes of the response, which a cut connection may have lost.
fn read_json<B: AsRef<[u8]>, E>(body: Result<B, E>) -> Result<Value, RelayError> {
    let body = body.map_err(|_| failed("GitHub's answer was cut"))?;
    serde_json::from_slice(body.as_ref()).map_err(|_| failed("GitHub's answer is not JSON"))
}

fn failed(reason: impl Into<String>) -> RelayError {
    RelayError::Provider {
        provider: provider_id(),
        reason: reason.into(),
    }
}

#[allow(clippy::expect_used, reason = "`github` is a valid provider id")]
fn provider_id() -> ProviderId {
    ProviderId::try_from(GITHUB_ID).expect("`github` is a valid provider id")
}
