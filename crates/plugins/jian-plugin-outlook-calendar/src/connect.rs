//! Browser authorization through the Jian relay, which holds Microsoft's OAuth client secret.

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use jian_plugin_api::{
    AccountRef, ConnectContext, ConnectFinish, ConnectStart, HostError, NewAccount, PendingConnect,
    PluginError, RelayCall, Secret, Started,
};
use jian_protocol::relay::connect::{
    ConnectExchangeBody, ConnectStartAnswer, ConnectStartBody, Exchanged,
};
use jian_protocol::relay::{ProviderId, connect_exchange_path, connect_start_path};
use serde_json::json;
use sha2::{Digest, Sha256};

use crate::{KIND_CALENDAR, OUTLOOK_CALENDAR_ID};

/// Starts a Microsoft OAuth flow while keeping its PKCE verifier in Jian.
pub(crate) async fn start(
    ctx: &ConnectContext<'_>,
    request: ConnectStart,
) -> Result<Started, PluginError> {
    let mut bytes = [0_u8; 32];
    getrandom::fill(&mut bytes)
        .map_err(|_| refused("no randomness is available to start Microsoft sign-in"))?;
    let verifier = URL_SAFE_NO_PAD.encode(bytes);
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    let answer = ctx
        .relay(RelayCall {
            path: connect_start_path(&provider()?),
            body: json!(ConnectStartBody {
                tenant: String::new(),
                account_ref: request.account_ref.clone(),
                code_challenge: challenge,
                return_to: request.callback_url,
                params: None,
            }),
        })
        .await
        .map_err(relay_failure)?;
    let answer: ConnectStartAnswer = serde_json::from_value(answer)
        .map_err(|_| refused("the Jian relay did not provide a Microsoft authorization address"))?;
    ctx.remember(PendingConnect {
        account_ref: request.account_ref,
        verifier: Some(Secret::new(verifier)),
        return_to: request.return_to,
        data: json!({ "accountName": request.name }),
    })
    .await?;
    Ok(Started {
        open_url: answer.authorize_url,
    })
}

/// Finishes Microsoft OAuth and stores the token pair in the vault.
pub(crate) async fn finish(
    ctx: &ConnectContext<'_>,
    request: ConnectFinish,
) -> Result<AccountRef, PluginError> {
    let pending = ctx
        .recall(&request.account_ref)
        .await?
        .ok_or_else(|| refused("this Microsoft sign-in was not started here or has expired"))?;
    let verifier = pending
        .verifier
        .ok_or_else(|| refused("the Microsoft sign-in has no PKCE verifier"))?;
    let handle = request
        .handle
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(|| refused("Microsoft did not return a sign-in handle; connect again"))?;
    let answer = ctx
        .relay(RelayCall {
            path: connect_exchange_path(&provider()?),
            body: json!(ConnectExchangeBody {
                handle,
                code_verifier: verifier.expose().to_owned(),
                params: None
            }),
        })
        .await
        .map_err(relay_failure)?;
    let exchanged: Exchanged = serde_json::from_value(answer)
        .map_err(|_| refused("the Jian relay's Microsoft response is unreadable"))?;
    let tokens = exchanged
        .tokens
        .ok_or_else(|| refused("the Jian relay did not return a Microsoft access token"))?;
    let secret = Secret::new(
        serde_json::to_string(&json!({
            "access_token": tokens.access_token,
            "refresh_token": tokens.refresh_token,
            "expires_at": tokens.expires_at,
        }))
        .map_err(|_| refused("the Microsoft credentials could not be stored"))?,
    );
    let name = pending.data["accountName"]
        .as_str()
        .filter(|name| !name.trim().is_empty())
        .unwrap_or("Outlook Calendar")
        .to_owned();
    ctx.create_account(NewAccount {
        name, kind: KIND_CALENDAR.to_owned(),
        config: json!({ "externalId": exchanged.external.id, "externalLabel": exchanged.external.label }),
        secret: Some(secret),
    }).await
}

fn provider() -> Result<ProviderId, PluginError> {
    ProviderId::try_from(OUTLOOK_CALENDAR_ID)
        .map_err(|_| refused("Outlook Calendar is not registered as a Jian relay provider"))
}

fn refused(reason: impl std::fmt::Display) -> PluginError {
    PluginError::Host(HostError::Refused(reason.to_string()))
}

fn relay_failure(error: PluginError) -> PluginError {
    let PluginError::Host(host) = error else {
        return error;
    };
    match host {
        HostError::RelayNotConfigured => {
            refused("connecting Outlook Calendar needs the Jian relay")
        }
        HostError::RelayRefused { code, .. } if code == "unknown_provider" => {
            refused("the Jian relay has no Outlook Calendar OAuth application configured")
        }
        HostError::RelayRefused { code, .. } if code == "handle_expired" => {
            refused("the Microsoft sign-in expired or was already used; connect again")
        }
        HostError::RelayRefused { message, .. } => refused(message),
        other => PluginError::Host(other),
    }
}
