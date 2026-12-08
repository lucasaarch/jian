//! Canva browser sign-in through the Jian relay, with end-to-end PKCE.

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

use crate::{CANVA_ID, KIND_ACCOUNT};

const SCOPES: &str = "design:meta:read design:content:read";

/// Starts OAuth and keeps the verifier in the one-time pending connection.
pub(crate) async fn start(
    ctx: &ConnectContext<'_>,
    request: ConnectStart,
) -> Result<Started, PluginError> {
    let mut bytes = [0_u8; 32];
    getrandom::fill(&mut bytes)
        .map_err(|_| refused("no randomness is available to start Canva sign-in"))?;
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
                params: Some(json!({ "scope": SCOPES })),
            }),
        })
        .await?;
    let answer: ConnectStartAnswer = serde_json::from_value(answer)
        .map_err(|_| refused("the Jian relay did not provide a Canva authorization address"))?;
    ctx.remember(PendingConnect {
        account_ref: request.account_ref,
        verifier: Some(Secret::new(verifier)),
        return_to: request.return_to,
        data: json!({ "name": request.name }),
    })
    .await?;
    Ok(Started {
        open_url: answer.authorize_url,
    })
}

/// Exchanges the relay handle and stores Canva's tokens in the vault.
pub(crate) async fn finish(
    ctx: &ConnectContext<'_>,
    request: ConnectFinish,
) -> Result<AccountRef, PluginError> {
    let pending = ctx
        .recall(&request.account_ref)
        .await?
        .ok_or_else(|| refused("this Canva sign-in was not started here, or was already used"))?;
    let verifier = pending
        .verifier
        .ok_or_else(|| refused("the Canva sign-in has no PKCE verifier"))?;
    let handle = request
        .handle
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(|| refused("Canva did not return a sign-in handle; connect again"))?;
    let answer = ctx
        .relay(RelayCall {
            path: connect_exchange_path(&provider()?),
            body: json!(ConnectExchangeBody {
                handle,
                code_verifier: verifier.expose().to_owned(),
                params: None,
            }),
        })
        .await?;
    let exchanged: Exchanged = serde_json::from_value(answer)
        .map_err(|_| refused("the Jian relay's Canva response is unreadable"))?;
    let tokens = exchanged
        .tokens
        .ok_or_else(|| refused("the Jian relay did not return Canva tokens"))?;
    let name = pending.data["name"]
        .as_str()
        .filter(|value| !value.trim().is_empty())
        .unwrap_or("Canva");
    let config =
        json!({ "externalId": exchanged.external.id, "teamId": exchanged.external.data["teamId"] });
    let secret = Secret::new(
        serde_json::to_string(&json!({
            "accessToken": tokens.access_token,
            "refreshToken": tokens.refresh_token,
            "expiresAt": tokens.expires_at,
        }))
        .map_err(|_| refused("the Canva credentials could not be stored"))?,
    );
    ctx.create_account(NewAccount {
        name: name.to_owned(),
        kind: KIND_ACCOUNT.to_owned(),
        config,
        secret: Some(secret),
    })
    .await
    .map_err(Into::into)
}

fn provider() -> Result<ProviderId, PluginError> {
    ProviderId::try_from(CANVA_ID)
        .map_err(|_| refused("Canva is not registered as a Jian relay provider"))
}

fn refused(message: &'static str) -> PluginError {
    PluginError::Host(HostError::Refused(message.to_owned()))
}
