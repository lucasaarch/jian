//! Browser sign-in through the Jian relay; OAuth credentials are kept in the account vault.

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

use crate::error::refused;
use crate::{ID, KIND};

const SCOPES: &str = "openid profile offline_access User.Read Mail.Read Mail.Send";

pub(crate) async fn start(
    ctx: &ConnectContext<'_>,
    request: ConnectStart,
) -> Result<Started, PluginError> {
    let mut bytes = [0_u8; 32];
    getrandom::fill(&mut bytes).map_err(|_| refused("Outlook sign-in could not start."))?;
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
                params: Some(json!({"scopes": SCOPES})),
            }),
        })
        .await
        .map_err(relay_failure)?;
    let answer: ConnectStartAnswer = serde_json::from_value(answer)
        .map_err(|_| refused("The Jian relay did not provide an Outlook authorization address."))?;
    ctx.remember(PendingConnect {
        account_ref: request.account_ref,
        verifier: Some(Secret::new(verifier)),
        return_to: request.return_to,
        data: json!({"accountName": request.name}),
    })
    .await?;
    Ok(Started {
        open_url: answer.authorize_url,
    })
}

pub(crate) async fn finish(
    ctx: &ConnectContext<'_>,
    request: ConnectFinish,
) -> Result<AccountRef, PluginError> {
    let pending = ctx
        .recall(&request.account_ref)
        .await?
        .ok_or_else(|| refused("This Outlook sign-in was not started here or has expired."))?;
    let verifier = pending
        .verifier
        .ok_or_else(|| refused("Outlook sign-in is missing its verifier."))?;
    let handle = request
        .handle
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(|| refused("Microsoft did not complete sign-in. Connect Outlook again."))?;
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
        .map_err(|_| refused("The Jian relay returned an unreadable Outlook sign-in response."))?;
    let tokens = exchanged
        .tokens
        .ok_or_else(|| refused("Microsoft did not return Outlook credentials."))?;
    let secret = Secret::new(
        serde_json::to_string(&tokens)
            .map_err(|_| refused("Outlook credentials could not be stored."))?,
    );
    let name = pending.data["accountName"]
        .as_str()
        .filter(|v| !v.trim().is_empty())
        .unwrap_or("Outlook")
        .to_owned();
    ctx.create_account(NewAccount {
        name,
        kind: KIND.to_owned(),
        config: json!({ "externalId": exchanged.external.id, "email": exchanged.external.label }),
        secret: Some(secret),
    })
    .await
}

fn provider() -> Result<ProviderId, PluginError> {
    ProviderId::try_from(ID)
        .map_err(|_| refused("Outlook Email is not registered as a Jian relay provider."))
}

fn relay_failure(error: PluginError) -> PluginError {
    match error {
        PluginError::Host(HostError::RelayNotConfigured) => {
            refused("Connecting Outlook Email requires the Jian relay.")
        }
        PluginError::Host(HostError::RelayRefused { code, .. }) if code == "unknown_provider" => {
            refused("The Jian relay has no Outlook OAuth application configured.")
        }
        PluginError::Host(HostError::RelayRefused { code, .. }) if code == "handle_expired" => {
            refused("The Outlook sign-in expired; connect again.")
        }
        PluginError::Host(HostError::RelayRefused { message, .. }) => refused(message),
        other => other,
    }
}
