//! The installation token: minted by the Jian relay, kept in the vault, renewed before it lapses,
//! and asked for on every call.
//!
//! The App's private key lives only in the relay, so the gateway cannot sign for a token itself:
//! [`mint`] asks the relay (`/v1/token/github/access`) for the installation the account is bound
//! to, and the relay refuses one that is not bound to this tenant. The host fills in the tenant.
//!
//! The old Jian made one token when a run began, so a run longer than the token's hour got a 401
//! halfway. Here each call asks [`bearer`], which answers from the vault while the token has
//! [`RENEW_BEFORE`] left and otherwise has a new one minted. Minting runs under the vault's lock
//! for the account (`update_secret`) and looks at the vault again once it holds the lock, so N
//! calls that all find it lapsed make one relay request, and the others use its result. The token
//! is only ever in the vault and in the memory of the call.

use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use jian_plugin_api::{AccountContext, HostError, PluginError, RelayCall, Secret};
use jian_protocol::relay::token::{AccessToken, AccessTokenBody};
use jian_protocol::relay::{ProviderId, RefusalCode, access_token_path};

use crate::GITHUB_ID;
use crate::config::{Config, Credentials};
use crate::error::GithubError;

/// A token with less than this left (seconds) is renewed. A call that starts with five minutes
/// in hand finishes long before it lapses, and GitHub's token lasts an hour.
pub const RENEW_BEFORE: i64 = 300;

/// Now, in Unix seconds.
#[must_use]
pub fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_secs()).unwrap_or(i64::MAX))
}

/// The token to call GitHub with now. `stale` is a token GitHub just refused (a 401): it is not
/// reused even if its time is not up, unless someone already replaced it.
pub async fn bearer<'a>(
    ctx: &'a AccountContext<'a>,
    config: &Config,
    stale: Option<&str>,
) -> Result<Secret, GithubError> {
    let credentials = Credentials::read(&ctx.secret().await?)?;
    if let Some(token) = usable(&credentials, stale) {
        return Ok(Secret::new(token));
    }
    let config = config.clone();
    let refused = stale.map(str::to_owned);
    // The closure's error is text, so the reason a mint failed is carried out beside it: a
    // `not_bound` from the relay must still read as "connect again" once it is back here.
    let failure: Arc<Mutex<Option<GithubError>>> = Arc::default();
    let failure_in = Arc::clone(&failure);
    let updated = ctx
        .update_secret(Box::new(move |current: Secret| {
            Box::pin(async move {
                let mut credentials = Credentials::read(&current).map_err(|e| e.to_string())?;
                // Another call renewed it while this one waited for the lock.
                if usable(&credentials, refused.as_deref()).is_some() {
                    return Ok(current);
                }
                let (token, expires_at) = match mint(ctx, &config).await {
                    Ok(minted) => minted,
                    Err(error) => {
                        let text = error.to_string();
                        if let Ok(mut slot) = failure_in.lock() {
                            *slot = Some(error);
                        }
                        return Err(text);
                    }
                };
                credentials.token = Some(token);
                credentials.expires_at = Some(expires_at);
                credentials.seal().map_err(|e| e.to_string())
            })
        }))
        .await;
    if let Err(error) = updated {
        let kept = failure.lock().ok().and_then(|mut slot| slot.take());
        return Err(kept.unwrap_or(GithubError::Host(error)));
    }
    let credentials = Credentials::read(&ctx.secret().await?)?;
    // Just made (or made by a call that held the lock first): used even if it came with less
    // than the margin, since the next call will renew it anyway.
    credentials
        .token
        .as_deref()
        .filter(|token| Some(*token) != stale)
        .map(Secret::new)
        .ok_or_else(|| GithubError::Token("the new token is not in the vault".to_owned()))
}

/// A token minted now, whatever the vault holds: the one there is passed as `stale`, so it is not
/// reused (unless another call replaced it meanwhile, with one minted just now).
pub async fn renew<'a>(
    ctx: &'a AccountContext<'a>,
    config: &Config,
) -> Result<Secret, GithubError> {
    let held = Credentials::read(&ctx.secret().await?)?.token;
    bearer(ctx, config, held.as_deref()).await
}

fn usable<'c>(credentials: &'c Credentials, stale: Option<&str>) -> Option<&'c str> {
    credentials
        .fresh(now(), RENEW_BEFORE)
        .filter(|token| Some(*token) != stale)
}

/// Asks the relay for a token for the account's installation: the token and when it lapses, in
/// Unix seconds.
pub async fn mint<'a>(
    ctx: &'a AccountContext<'a>,
    config: &Config,
) -> Result<(String, i64), GithubError> {
    let provider = ProviderId::try_from(GITHUB_ID)
        .map_err(|_| GithubError::Config("the plugin's id is not a relay provider"))?;
    let body = AccessTokenBody {
        // The host writes its own tenant here: a plugin cannot ask for another's binding.
        tenant: String::new(),
        external_id: config.installation_id.to_string(),
    };
    let body = serde_json::to_value(body)
        .map_err(|_| GithubError::Config("the token request could not be written"))?;
    let answer = ctx
        .relay(RelayCall {
            path: access_token_path(&provider),
            body,
        })
        .await
        .map_err(relay_failure)?;
    let token: AccessToken = serde_json::from_value(answer)
        .map_err(|_| GithubError::Token("the relay's answer is not a token".to_owned()))?;
    if token.token.is_empty() {
        return Err(GithubError::Token(
            "the relay's answer has no token".to_owned(),
        ));
    }
    Ok((token.token, token.expires_at))
}

/// A relay failure in words a person can act on: an installation that is gone asks for a new
/// connect, a gateway with no relay says so, anything else keeps the relay's own reason.
fn relay_failure(error: PluginError) -> GithubError {
    match error {
        PluginError::Host(HostError::RelayRefused { code, .. })
            if is_code(&code, RefusalCode::NotBound) =>
        {
            GithubError::NotInstalled
        }
        PluginError::Host(HostError::RelayRefused { message, .. }) => GithubError::Token(message),
        PluginError::Host(HostError::RelayNotConfigured) => GithubError::NoRelay,
        other => GithubError::Host(other),
    }
}

/// Whether the relay's `code` (`snake_case`, as the host passes it) is `expected`.
pub(crate) fn is_code(code: &str, expected: RefusalCode) -> bool {
    serde_json::to_value(expected).is_ok_and(|value| value.as_str() == Some(code))
}
