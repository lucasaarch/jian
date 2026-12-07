//! Connecting GitHub through Jian's one GitHub App, which the Jian relay holds.
//!
//! [`start`] makes a PKCE verifier, keeps it in the pending connect and asks the relay
//! (`/v1/connect/github/start`) where to send the person: the App's install page, carrying the
//! relay's signed state. The person installs the App (or picks an installation they already
//! have); GitHub returns them to the relay, which proves they can see that installation and sends
//! the browser to the gateway's `callback_url` with a one-time `?handle=…`. [`finish`] swaps the
//! handle and the verifier at the relay (`/v1/connect/github/exchange`) for the installation it
//! bound and makes the account, named after the user or organization it is on.
//!
//! Nothing secret comes back: the relay mints installation tokens on request (see
//! [`crate::token`]), so the account starts with an empty vault document and no key.

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use jian_plugin_api::{
    AccountRef, ConnectContext, ConnectFinish, ConnectStart, HostError, NewAccount, PendingConnect,
    PluginError, RelayCall, Secret, Started,
};
use jian_protocol::relay::connect::{
    ConnectExchangeBody, ConnectStartAnswer, ConnectStartBody, Exchanged,
};
use jian_protocol::relay::{ProviderId, RefusalCode, connect_exchange_path, connect_start_path};
use ring::digest::{SHA256, digest};
use ring::rand::{SecureRandom as _, SystemRandom};
use serde_json::json;

use crate::config::{Config, Credentials};
use crate::token::is_code;
use crate::{GITHUB_ID, KIND_INSTALLATION};

/// Random bytes in a verifier: 32 make 43 URL-safe characters, the least RFC 7636 allows.
const VERIFIER_BYTES: usize = 32;

fn refused(why: impl std::fmt::Display) -> PluginError {
    PluginError::Host(HostError::Refused(why.to_string()))
}

fn provider() -> Result<ProviderId, PluginError> {
    ProviderId::try_from(GITHUB_ID).map_err(|_| refused("the plugin's id is not a relay provider"))
}

/// A fresh PKCE verifier and its S256 challenge.
fn pkce() -> Result<(String, String), PluginError> {
    let mut bytes = [0_u8; VERIFIER_BYTES];
    SystemRandom::new().fill(&mut bytes).map_err(|_| {
        PluginError::Host(HostError::Failed("no randomness for the sign-in".into()))
    })?;
    let verifier = URL_SAFE_NO_PAD.encode(bytes);
    let challenge = URL_SAFE_NO_PAD.encode(digest(&SHA256, verifier.as_bytes()));
    Ok((verifier, challenge))
}

/// A relay failure in words the person connecting can act on. The relay's code decides; its
/// message is kept for a code this plugin has nothing better to say about.
fn relay_failure(error: PluginError) -> PluginError {
    let PluginError::Host(host) = error else {
        return error;
    };
    match host {
        HostError::RelayNotConfigured => {
            refused("connecting GitHub needs the Jian relay, and this gateway has none configured")
        }
        HostError::RelayRefused { code, message } => {
            let words = if is_code(&code, RefusalCode::HandleExpired) {
                "the GitHub install took too long or was already finished; connect GitHub again"
            } else if is_code(&code, RefusalCode::AccessNotProven) {
                "GitHub did not show that you can see this installation; install the App on an account you manage and connect again"
            } else if is_code(&code, RefusalCode::InvalidReturnTo) {
                "the Jian relay does not accept this gateway's address to come back to; check the gateway's public URL"
            } else if is_code(&code, RefusalCode::UnknownProvider) {
                "the Jian relay has no GitHub App set up"
            } else {
                return refused(message);
            };
            refused(words)
        }
        other => PluginError::Host(other),
    }
}

/// Asks the relay for the App's install page and keeps the verifier for [`finish`].
///
/// # Errors
///
/// A refusal in words for the person: no relay, or the relay refused the return address.
pub(crate) async fn start(
    ctx: &ConnectContext<'_>,
    request: ConnectStart,
) -> Result<Started, PluginError> {
    let (verifier, challenge) = pkce()?;
    let body = ConnectStartBody {
        // The host writes its own tenant here, so a plugin cannot bind for another.
        tenant: String::new(),
        account_ref: request.account_ref.clone(),
        code_challenge: challenge,
        // The relay sends the browser back to the gateway's callback, which finishes the connect
        // itself and shows a page saying how it went; the screen that started it sees the account
        // appear. Nothing sends the person on to `request.return_to`.
        return_to: request.callback_url,
        params: None,
    };
    let body =
        serde_json::to_value(body).map_err(|_| refused("the sign-in could not be written"))?;
    let answer = ctx
        .relay(RelayCall {
            path: connect_start_path(&provider()?),
            body,
        })
        .await
        .map_err(relay_failure)?;
    let answer: ConnectStartAnswer = serde_json::from_value(answer)
        .map_err(|_| refused("the Jian relay did not say where to install GitHub"))?;
    ctx.remember(PendingConnect {
        account_ref: request.account_ref,
        verifier: Some(Secret::new(verifier)),
        // Kept because a pending connect has one, not because anything reads it here: the
        // callback answers a page of its own and redirects nowhere.
        return_to: request.return_to,
        data: json!({}),
    })
    .await?;
    Ok(Started {
        open_url: answer.authorize_url,
    })
}

/// Swaps the relay's handle for the installation it bound and makes its account.
///
/// # Errors
///
/// A refusal when the connect was not started here or was already used, when the browser came
/// back without a handle, when the relay refuses the exchange, or when an account with that name
/// exists (one installation of the App per user or organization, so a second one is the same).
pub(crate) async fn finish(
    ctx: &ConnectContext<'_>,
    request: ConnectFinish,
) -> Result<AccountRef, PluginError> {
    let pending = ctx
        .recall(&request.account_ref)
        .await?
        .ok_or_else(|| refused("this connect was not started here, or was already used"))?;
    let verifier = pending
        .verifier
        .ok_or_else(|| refused("this connect has no sign-in to finish"))?;
    let handle = request
        .handle
        .filter(|handle| !handle.trim().is_empty())
        .ok_or_else(|| {
            refused("GitHub did not come back with an installation; connect GitHub again")
        })?;
    let body = ConnectExchangeBody {
        handle,
        code_verifier: verifier.expose().to_owned(),
        params: None,
    };
    let body =
        serde_json::to_value(body).map_err(|_| refused("the sign-in could not be written"))?;
    let answer = ctx
        .relay(RelayCall {
            path: connect_exchange_path(&provider()?),
            body,
        })
        .await
        .map_err(relay_failure)?;
    let exchanged: Exchanged = serde_json::from_value(answer)
        .map_err(|_| refused("the Jian relay's answer names no GitHub installation"))?;
    let external = exchanged.external;
    let installation_id: u64 = external
        .id
        .parse()
        .map_err(|_| refused("the Jian relay's answer names no GitHub installation"))?;
    let login = external
        .label
        .or_else(|| external.data["accountLogin"].as_str().map(str::to_owned))
        .ok_or_else(|| refused("GitHub did not say which account the App is installed on"))?;
    let config = Config::for_installation(
        installation_id,
        &login,
        external.data["accountType"].as_str(),
    )
    .map_err(refused)?;
    // An empty document, so the first token has a vault row to be written under the lock.
    let secret = Credentials::default().seal().map_err(refused)?;
    let name = config["login"].as_str().unwrap_or(&login).to_owned();
    // Always an installation: a connect never makes an account of the legacy token kind.
    ctx.create_account(NewAccount {
        name: name.clone(),
        kind: KIND_INSTALLATION.to_owned(),
        config,
        secret: Some(secret),
    })
    .await
    .map_err(|error| match error {
        // The binding the exchange made stays: the account already there may be this very
        // installation, and unbinding it would cut that account off.
        PluginError::Host(HostError::NameTaken) => refused(format!(
            "a GitHub account named {name} is already connected; disconnect it first to connect it again"
        )),
        other => other,
    })
}
