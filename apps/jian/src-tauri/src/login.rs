//! Signing in to the Cloud: authorization code with PKCE over a loopback listener (RFC 7636,
//! RFC 8252 §7.3). The browser carries only a short-lived code back to this app; the session is
//! handed over in the app's own request, to whoever holds the verifier.

use std::net::{Ipv4Addr, SocketAddr};
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::net::{TcpListener, TcpStream};
use tokio_util::sync::CancellationToken;
use url::Url;

use crate::session::{Kind, Session, Store, own_server_url};

/// The Cloud the app signs in to. Fixed when the app is built, never typed by the person.
pub const CLOUD_URL: &str = match option_env!("JIAN_CLOUD_URL") {
    Some(url) => url,
    None => "https://cloud.usejian.app",
};
/// How long the person has to finish in the browser before the attempt ends.
pub const WAIT: Duration = Duration::from_secs(10 * 60);
/// A browser that connects and says nothing must not hold the listener.
const READ_TIMEOUT: Duration = Duration::from_secs(5);
const REQUEST_LIMIT: usize = 8 * 1024;
const CALLBACK_PATH: &str = "/callback";
const EXCHANGE_TIMEOUT: Duration = Duration::from_secs(15);
const GATEWAY_TIMEOUT: Duration = Duration::from_secs(5);

const DONE_PAGE: &str = "<!doctype html><meta charset=utf-8><title>Jian</title>\
<p>You can close this tab and go back to Jian.</p>";
const REFUSED_PAGE: &str = "<!doctype html><meta charset=utf-8><title>Jian</title>\
<p>This sign-in could not be finished. Go back to Jian and try again.</p>";

fn random_url_safe() -> Result<String, String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|_| "The system has no random numbers.".to_owned())?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

/// BASE64URL(SHA-256(verifier)), without padding.
fn challenge(verifier: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}

/// Compares without stopping at the first different byte, so the time says nothing about `state`.
fn same(a: &str, b: &str) -> bool {
    a.len() == b.len()
        && a.bytes()
            .zip(b.bytes())
            .fold(0, |all, (x, y)| all | (x ^ y))
            == 0
}

/// The Cloud's address with a trailing slash, so paths join under it.
fn cloud(text: &str) -> Result<Url, String> {
    let mut url = Url::parse(text).map_err(|_| "The Cloud address is not valid.".to_owned())?;
    if !url.path().ends_with('/') {
        let path = format!("{}/", url.path());
        url.set_path(&path);
    }
    Ok(url)
}

/// One sign-in in progress: the listener the browser comes back to, and what proves it is ours.
pub struct Attempt {
    listener: TcpListener,
    verifier: String,
    state: String,
}

/// What the callback brought, with what the exchange needs to name again.
pub struct Granted {
    code: String,
    verifier: String,
    redirect_uri: String,
}

impl Attempt {
    /// Listens on an ephemeral port of the loopback interface, and on nothing else.
    pub async fn start() -> Result<Self, String> {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
            .await
            .map_err(|_| "The app could not listen for the browser.".to_owned())?;
        Ok(Self {
            listener,
            verifier: random_url_safe()?,
            state: random_url_safe()?,
        })
    }

    pub fn local_addr(&self) -> Option<SocketAddr> {
        self.listener.local_addr().ok()
    }

    fn redirect_uri(&self) -> Result<String, String> {
        let addr = self.local_addr().ok_or("The listener has no address.")?;
        Ok(format!("http://127.0.0.1:{}{CALLBACK_PATH}", addr.port()))
    }

    /// The page of the Cloud the browser opens.
    pub fn connect_url(&self, cloud_url: &str) -> Result<Url, String> {
        let mut url = cloud(cloud_url)?
            .join("connect")
            .map_err(|_| "The Cloud address is not valid.".to_owned())?;
        url.query_pairs_mut()
            .append_pair("redirect_uri", &self.redirect_uri()?)
            .append_pair("state", &self.state)
            .append_pair("code_challenge", &challenge(&self.verifier))
            .append_pair("code_challenge_method", "S256");
        Ok(url)
    }

    /// Waits for the one callback. The listener is gone when this returns, so a second request
    /// finds nothing to answer it; a wrong `state`, the time running out or `cancel` end the
    /// attempt.
    pub async fn wait(
        self,
        timeout: Duration,
        cancel: &CancellationToken,
    ) -> Result<Granted, String> {
        let redirect_uri = self.redirect_uri()?;
        let code = tokio::select! {
            () = cancel.cancelled() => Err("Sign-in was cancelled.".to_owned()),
            found = tokio::time::timeout(timeout, self.callback()) => {
                found.unwrap_or_else(|_| Err("Sign-in took too long. Try again.".to_owned()))
            }
        }?;
        Ok(Granted {
            code,
            verifier: self.verifier,
            redirect_uri,
        })
    }

    async fn callback(&self) -> Result<String, String> {
        loop {
            let (mut stream, _) = self
                .listener
                .accept()
                .await
                .map_err(|_| "The app stopped listening for the browser.".to_owned())?;
            let Some(target) = read_target(&mut stream).await else {
                continue;
            };
            let Ok(url) = Url::parse(&format!("http://127.0.0.1{target}")) else {
                continue;
            };
            // A favicon or a probe is not the callback and does not end the attempt.
            if url.path() != CALLBACK_PATH {
                respond(&mut stream, "404 Not Found", "").await;
                continue;
            }
            let query = |name: &str| {
                url.query_pairs()
                    .find(|(key, _)| key == name)
                    .map(|(_, value)| value.into_owned())
            };
            let state_ok = query("state").is_some_and(|state| same(&state, &self.state));
            let code = query("code").filter(|code| !code.is_empty());
            return match code {
                Some(code) if state_ok => {
                    respond(&mut stream, "200 OK", DONE_PAGE).await;
                    Ok(code)
                }
                _ => {
                    respond(&mut stream, "400 Bad Request", REFUSED_PAGE).await;
                    Err(if state_ok {
                        "The Cloud did not allow this sign-in.".to_owned()
                    } else {
                        "The sign-in did not come from this app. Try again.".to_owned()
                    })
                }
            };
        }
    }
}

/// The request target of a `GET`, read from its first line.
async fn read_target(stream: &mut TcpStream) -> Option<String> {
    let mut buffer = Vec::new();
    let mut chunk = [0u8; 1024];
    let read = async {
        while !buffer.windows(2).any(|pair| pair == b"\r\n") && buffer.len() < REQUEST_LIMIT {
            match stream.read(&mut chunk).await {
                Ok(0) | Err(_) => return None,
                Ok(n) => buffer.extend_from_slice(&chunk[..n]),
            }
        }
        Some(())
    };
    tokio::time::timeout(READ_TIMEOUT, read).await.ok()??;
    let line = buffer.split(|byte| *byte == b'\r').next()?;
    let line = std::str::from_utf8(line).ok()?;
    let mut parts = line.split(' ');
    (parts.next()? == "GET").then_some(())?;
    parts.next().map(str::to_owned)
}

async fn respond(stream: &mut TcpStream, status: &str, body: &str) {
    let head = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\n\
         Cache-Control: no-store\r\nConnection: close\r\n\r\n",
        body.len()
    );
    // The person's browser is gone if this fails; there is nothing else to do about it.
    let _ = stream.write_all(head.as_bytes()).await;
    let _ = stream.write_all(body.as_bytes()).await;
    let _ = stream.shutdown().await;
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Granting {
    token: String,
    expires_at: Option<String>,
    gateway_url: String,
    /// Once jian-cloud has a refresh it comes here, and goes into the same keychain entry.
    #[serde(default)]
    refresh_token: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GatewayLocation {
    gateway_url: String,
}

#[derive(Serialize)]
struct Revocation<'a> {
    token: &'a str,
}

#[derive(Debug)]
enum GatewayLookupError {
    Unauthorized,
    Unavailable,
}

/// Keeps a Cloud session on the gateway the Cloud currently assigns to it. A Cloud outage does
/// not invalidate a session; only the Cloud refusing its token does.
pub async fn refresh_gateway(store: &Store, cloud_url: &str) -> Option<Session> {
    let mut session = store.current()?;
    if session.kind != Kind::Cloud {
        return Some(session);
    }

    match current_gateway_url(cloud_url, &session.token).await {
        Ok(gateway_url) => {
            let current = store.current()?;
            if current.token != session.token || current.gateway_url != session.gateway_url {
                return Some(current);
            }
            session = current;
            if session.gateway_url != gateway_url {
                session.gateway_url = gateway_url;
                store.set(&session);
            }
        }
        Err(GatewayLookupError::Unauthorized) => {
            return match store.current() {
                Some(current) if current.token == session.token => {
                    store.clear();
                    None
                }
                current => current,
            };
        }
        Err(GatewayLookupError::Unavailable) => {
            tracing::warn!("the Cloud could not confirm the gateway for this session");
            return store.current();
        }
    }

    Some(session)
}

/// Revokes a Cloud refresh family on explicit sign-out. Own sessions and older Cloud sessions
/// without a refresh credential have nothing to revoke.
pub async fn revoke_refresh_token(store: &Store, cloud_url: &str) -> Result<(), String> {
    let Some(session) = store.current() else {
        return Ok(());
    };
    if session.kind != Kind::Cloud {
        return Ok(());
    }
    let Some(refresh_token) = session.refresh_token.as_deref() else {
        return Ok(());
    };

    let endpoint = cloud(cloud_url)?
        .join("api/connect/revoke")
        .map_err(|_| "The Cloud address is not valid.".to_owned())?;
    jian_remote::tls::install_provider();
    let client = reqwest::Client::builder()
        .timeout(GATEWAY_TIMEOUT)
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "The connection could not be set up.".to_owned())?;
    let response = client
        .post(endpoint)
        .json(&Revocation {
            token: refresh_token,
        })
        .send()
        .await
        .map_err(|_| "The Cloud did not answer.".to_owned())?;
    if !response.status().is_success() {
        return Err("The Cloud could not revoke this session.".to_owned());
    }
    Ok(())
}

async fn current_gateway_url(cloud_url: &str, token: &str) -> Result<String, GatewayLookupError> {
    let endpoint = cloud(cloud_url)
        .map_err(|_| GatewayLookupError::Unavailable)?
        .join("api/connect/gateway")
        .map_err(|_| GatewayLookupError::Unavailable)?;
    jian_remote::tls::install_provider();
    let client = reqwest::Client::builder()
        .timeout(GATEWAY_TIMEOUT)
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| GatewayLookupError::Unavailable)?;
    let response = client
        .get(endpoint)
        .bearer_auth(token)
        .send()
        .await
        .map_err(|_| GatewayLookupError::Unavailable)?;
    if response.status().as_u16() == 401 {
        return Err(GatewayLookupError::Unauthorized);
    }
    if !response.status().is_success() {
        return Err(GatewayLookupError::Unavailable);
    }
    let location: GatewayLocation = response
        .json()
        .await
        .map_err(|_| GatewayLookupError::Unavailable)?;
    let gateway =
        own_server_url(&location.gateway_url).map_err(|_| GatewayLookupError::Unavailable)?;
    Ok(gateway.as_str().trim_end_matches('/').to_owned())
}

/// Trades the code for the session and keeps it, only when the Cloud agrees.
async fn exchange(store: &Store, cloud_url: &str, granted: Granted) -> Result<Session, String> {
    let url = cloud(cloud_url)?
        .join("api/connect/token")
        .map_err(|_| "The Cloud address is not valid.".to_owned())?;
    jian_remote::tls::install_provider();
    let client = reqwest::Client::builder()
        .timeout(EXCHANGE_TIMEOUT)
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "The connection could not be set up.".to_owned())?;
    let response = client
        .post(url)
        .json(&json!({
            "code": granted.code,
            "code_verifier": granted.verifier,
            "redirect_uri": granted.redirect_uri,
        }))
        .send()
        .await
        .map_err(|_| "The Cloud did not answer.".to_owned())?;
    if response.status().as_u16() == 400 {
        return Err("The Cloud refused this sign-in. Try again.".to_owned());
    }
    if !response.status().is_success() {
        return Err("The Cloud could not finish the sign-in.".to_owned());
    }
    let granting: Granting = response
        .json()
        .await
        .map_err(|_| "The Cloud's answer was not what the app expected.".to_owned())?;
    // The token goes to this address from now on: it gets the same check as an own server's.
    let gateway = own_server_url(&granting.gateway_url)
        .map_err(|_| "The Cloud sent a server address the app will not use.".to_owned())?;
    let session = Session {
        kind: Kind::Cloud,
        gateway_url: gateway.as_str().trim_end_matches('/').to_owned(),
        token: granting.token,
        expires_at: granting.expires_at,
        refresh_token: granting.refresh_token,
    };
    store.set(&session);
    Ok(session)
}

/// The whole sign-in: listen, open the browser with `open`, wait for the callback, exchange.
pub async fn sign_in(
    store: &Store,
    cloud_url: &str,
    open: impl FnOnce(&str) -> Result<(), String>,
    cancel: &CancellationToken,
) -> Result<Session, String> {
    let attempt = Attempt::start().await?;
    open(attempt.connect_url(cloud_url)?.as_str())?;
    let granted = attempt.wait(WAIT, cancel).await?;
    exchange(store, cloud_url, granted).await
}

#[cfg(test)]
mod tests;
