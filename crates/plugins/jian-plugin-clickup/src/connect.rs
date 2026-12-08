//! Browser authorization through Jian's relay, which holds the `ClickUp` OAuth client secret.

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use jian_plugin_api::{
    AccountRef, ConnectContext, ConnectFinish, ConnectStart, HostError, NewAccount, PendingConnect,
    PluginError, RelayCall, Secret, Started,
};
use jian_protocol::relay::connect::{
    ConnectExchangeBody, ConnectStartAnswer, ConnectStartBody, Exchanged,
};
use jian_protocol::relay::{connect_exchange_path, connect_start_path};
use serde_json::json;
use sha2::{Digest, Sha256};

use crate::api::API_BASE;
use crate::{CLICKUP_ID, KIND_ACCOUNT};

const NOT_STARTED: &str = "this ClickUp sign-in was not started here, or was already used";

fn refused(why: impl std::fmt::Display) -> PluginError {
    PluginError::Host(HostError::Refused(why.to_string()))
}

/// Starts `ClickUp` OAuth, keeping the verifier outside of account settings.
pub(crate) async fn start(
    ctx: &ConnectContext<'_>,
    request: ConnectStart,
) -> Result<Started, PluginError> {
    let account_name = request.name;
    let mut bytes = [0_u8; 32];
    getrandom::fill(&mut bytes)
        .map_err(|_| refused("no randomness is available to start ClickUp sign-in"))?;
    let verifier = URL_SAFE_NO_PAD.encode(bytes);
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));

    let answer = ctx
        .relay(RelayCall {
            path: connect_start_path(&relay_provider()?),
            body: json!(ConnectStartBody {
                tenant: String::new(),
                account_ref: request.account_ref.clone(),
                // ClickUp's public OAuth authorization code flow does not document PKCE. The
                // relay binds the browser return to its own signed state; it ignores this field
                // for ClickUp while keeping the common connect contract intact.
                code_challenge: challenge,
                return_to: request.callback_url,
                params: None,
            }),
        })
        .await
        .map_err(relay_failure)?;
    let answer: ConnectStartAnswer = serde_json::from_value(answer)
        .map_err(|_| refused("the Jian relay did not provide a ClickUp authorization address"))?;
    ctx.remember(PendingConnect {
        account_ref: request.account_ref,
        verifier: Some(Secret::new(verifier)),
        return_to: request.return_to,
        data: json!({ "accountName": account_name }),
    })
    .await?;
    Ok(Started {
        open_url: answer.authorize_url,
    })
}

/// Completes a `ClickUp` OAuth exchange and stores its bearer token in the vault.
pub(crate) async fn finish(
    ctx: &ConnectContext<'_>,
    request: ConnectFinish,
) -> Result<AccountRef, PluginError> {
    let pending = ctx
        .recall(&request.account_ref)
        .await?
        .ok_or_else(|| refused(NOT_STARTED))?;
    let verifier = pending
        .verifier
        .ok_or_else(|| refused("the ClickUp sign-in has no verifier"))?;
    let handle = request
        .handle
        .filter(|handle| !handle.trim().is_empty())
        .ok_or_else(|| refused("ClickUp did not return a sign-in handle; connect again"))?;
    let answer = ctx
        .relay(RelayCall {
            path: connect_exchange_path(&relay_provider()?),
            body: json!(ConnectExchangeBody {
                handle,
                code_verifier: verifier.expose().to_owned(),
                params: None,
            }),
        })
        .await
        .map_err(relay_failure)?;
    let exchanged: Exchanged = serde_json::from_value(answer)
        .map_err(|_| refused("the Jian relay's ClickUp response is unreadable"))?;
    let tokens = exchanged
        .tokens
        .ok_or_else(|| refused("the Jian relay did not return a ClickUp access token"))?;
    let config = json!({
        "apiBase": API_BASE,
        "externalId": exchanged.external.id,
        "externalLabel": exchanged.external.label,
    });
    let secret = Secret::new(
        serde_json::to_string(&json!({ "accessToken": tokens.access_token }))
            .map_err(|_| refused("the ClickUp credentials could not be stored"))?,
    );
    let account_name = pending.data["accountName"]
        .as_str()
        .filter(|name| !name.trim().is_empty())
        .unwrap_or("ClickUp")
        .to_owned();
    ctx.create_account(NewAccount {
        name: account_name,
        kind: KIND_ACCOUNT.to_owned(),
        config,
        secret: Some(secret),
    })
    .await
}

fn relay_provider() -> Result<jian_protocol::relay::ProviderId, PluginError> {
    jian_protocol::relay::ProviderId::try_from(CLICKUP_ID)
        .map_err(|_| refused("ClickUp is not registered as a Jian relay provider"))
}

fn relay_failure(error: PluginError) -> PluginError {
    let PluginError::Host(host) = error else {
        return error;
    };
    match host {
        HostError::RelayNotConfigured => refused("connecting ClickUp needs the Jian relay"),
        HostError::RelayRefused { code, .. } if code == "unknown_provider" => {
            refused("the Jian relay has no ClickUp OAuth application configured")
        }
        HostError::RelayRefused { code, .. } if code == "invalid_return_to" => {
            refused("the Jian relay does not accept this gateway's public address")
        }
        HostError::RelayRefused { code, .. } if code == "handle_expired" => {
            refused("the ClickUp sign-in expired or was already used; connect again")
        }
        other => match other {
            HostError::RelayRefused { message, .. } => refused(message),
            other => PluginError::Host(other),
        },
    }
}
