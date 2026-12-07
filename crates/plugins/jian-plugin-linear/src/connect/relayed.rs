//! Signing in with Jian's own Linear application, which the relay holds: the owner makes nothing
//! in Linear, and the application's secret never reaches the gateway.
//!
//! 1. `start` asks the relay for Linear's authorize address, with the PKCE challenge and where the
//!    browser comes back to: `return_to` with the attempt's `state` added, so the gateway's
//!    callback page knows the attempt. Linear sends the person to the relay, which keeps the code
//!    under a one-time handle and sends them on to that address with `handle` added.
//! 2. `finish` gives the relay the handle and the PKCE verifier; the relay swaps the code with the
//!    application's secret, learns which workspace the token is for, binds it to this tenant (so
//!    its webhooks reach it) and answers the tokens and the workspace.
//!
//! The tokens are renewed through the relay too (`oauth::bearer`), since only it can.

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use jian_plugin_api::{
    AccountRef, ConnectContext, PendingConnect, PluginError, RelayCall, Secret, Started,
};
use jian_protocol::relay::connect::{
    ConnectExchangeBody, ConnectStartAnswer, ConnectStartBody, Exchanged,
};
use jian_protocol::relay::{connect_exchange_path, connect_start_path};
use serde_json::json;
use sha2::{Digest, Sha256};
use url::Url;

use super::{Kept, NOT_STARTED, Sealed, Workspace, keep, refused};
use crate::config::{Credentials, OAuthApp};
use crate::ids::id as plain_id;
use crate::oauth::{random, relay_provider};

/// Starts a sign-in through the relay. `back` is where the browser returns, already checked.
pub(super) async fn start(
    ctx: &ConnectContext<'_>,
    account_ref: String,
    mut back: Url,
    mut kept: Kept,
) -> Result<Started, PluginError> {
    kept.app = OAuthApp::Relay;
    back.query_pairs_mut().append_pair("state", &account_ref);
    let verifier = random(32).map_err(refused)?;
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    let body = ConnectStartBody {
        // The host puts its own tenant here, whatever is written.
        tenant: String::new(),
        account_ref: account_ref.clone(),
        code_challenge: challenge,
        return_to: back.to_string(),
        params: Some(json!({ "actorApp": kept.config.actor_app })),
    };
    let answer = ctx
        .relay(RelayCall {
            path: connect_start_path(&relay_provider()),
            body: json!(body),
        })
        .await?;
    let started: ConnectStartAnswer =
        serde_json::from_value(answer).map_err(|_| refused("the relay's answer is unreadable"))?;
    let sealed = serde_json::to_string(&Sealed {
        verifier,
        client_secret: None,
    })
    .map_err(|_| refused("the sign-in could not be kept"))?;
    ctx.remember(PendingConnect {
        account_ref,
        verifier: Some(Secret::new(sealed)),
        return_to: back.into(),
        data: json!(kept),
    })
    .await?;
    Ok(Started {
        open_url: started.authorize_url,
    })
}

/// Finishes a sign-in through the relay with the `handle` the browser brought back.
pub(super) async fn finish(
    ctx: &ConnectContext<'_>,
    handle: Option<String>,
    kept: Kept,
    verifier: &str,
) -> Result<AccountRef, PluginError> {
    let handle = handle
        .filter(|handle| !handle.is_empty())
        .ok_or_else(|| refused(NOT_STARTED))?;
    let answer = ctx
        .relay(RelayCall {
            path: connect_exchange_path(&relay_provider()),
            body: json!(ConnectExchangeBody {
                handle,
                code_verifier: verifier.to_owned(),
                params: None,
            }),
        })
        .await?;
    let exchanged: Exchanged =
        serde_json::from_value(answer).map_err(|_| refused("the relay's answer is unreadable"))?;
    let tokens = exchanged
        .tokens
        .ok_or_else(|| refused("the relay gave no Linear token"))?;
    let workspace_id = plain_id(&exchanged.external.id)
        .ok_or_else(|| refused("the relay did not say which Linear workspace this is"))?
        .to_owned();
    let credentials = Credentials {
        app: OAuthApp::Relay,
        access_token: Some(tokens.access_token),
        refresh_token: tokens.refresh_token,
        expires_at: tokens.expires_at,
        ..Credentials::default()
    };
    keep(
        ctx,
        kept,
        &credentials,
        Some(Workspace {
            id: workspace_id,
            name: exchanged.external.label,
        }),
    )
    .await
}
