//! Linking a channel account by sending the person to the provider and back, for any channel
//! that offers it ([`ChannelConnect`]).
//!
//! - `POST /v1/channels/{id}/connect` (owner only) makes a one-time state naming the tenant and
//!   the account, keeps it in the account's session and asks the channel for the address to send
//!   the person to.
//! - `GET /v1/public/channel-callback/{kind}` is where the provider sends them back. It carries
//!   no token: the state is the only thing that says whose account this is, and it works once.
//!   The channel turns the code into an installed account; the gateway records its address and
//!   session and starts the connection.

use std::sync::Arc;

use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use base64::Engine as _;
use jian_channel_api::{ChannelError, ChannelProvider, ConnectFinish, ConnectStart, PairingMethod};
use jian_protocol::channels::ChannelConnectView;
use jian_store::{ChannelAccountId, TenantId};
use serde::{Deserialize, Serialize};

use crate::AppState;
use crate::channels::hub::HubError;
use crate::http::auth::Principal;
use crate::http::records::{failure, now_ms};
use crate::http::{Refusal, not_found, refuse};

const STATE_KEY: &str = "connect_state";
const MAX_STATE_BYTES: usize = 512;
/// How long a state may wait for the person to come back. It is a bearer secret in a public URL.
const STATE_TTL_MS: i64 = 10 * 60 * 1000;

#[derive(Deserialize)]
pub(crate) struct Callback {
    code: Option<String>,
    state: Option<String>,
    error: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Connected {
    account_id: String,
    address: String,
}

fn invalid_state() -> Refusal {
    refuse(
        StatusCode::BAD_REQUEST,
        "invalid_state",
        "invalid connect state",
    )
}

fn unsupported() -> Refusal {
    refuse(
        StatusCode::NOT_IMPLEMENTED,
        "unsupported",
        "this channel is not linked by sending the person to its provider",
    )
}

fn not_configured() -> Refusal {
    refuse(
        StatusCode::SERVICE_UNAVAILABLE,
        "not_configured",
        "this channel is not configured on this gateway",
    )
}

/// The channel registered as `name`, when it is linked by a connect flow.
fn connecting(app: &AppState, name: &str) -> Result<Arc<dyn ChannelProvider>, Refusal> {
    let provider = app.channels.provider(name).ok_or_else(|| {
        refuse(
            StatusCode::NOT_IMPLEMENTED,
            "no_provider",
            "no such channel",
        )
    })?;
    if provider.connect().is_none() {
        return Err(unsupported());
    }
    Ok(provider)
}

/// `POST /v1/channels/{id}/connect`: starts linking the account through its provider.
pub(crate) async fn start(
    State(app): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
) -> Result<Json<ChannelConnectView>, Refusal> {
    let (ctx, account) = crate::channels::routes::seen(&app, &principal, &id).await?;
    let provider = connecting(&app, &account.provider)?;
    let connect = provider.connect().ok_or_else(unsupported)?;
    let mut nonce = [0_u8; 32];
    getrandom::fill(&mut nonce).map_err(|_| {
        refuse(
            StatusCode::INTERNAL_SERVER_ERROR,
            "internal",
            "could not start connecting the account",
        )
    })?;
    let nonce = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(nonce);
    let state = format!("{}:{}:{nonce}", ctx.id(), account.id);
    let started = connect
        .start(ConnectStart {
            state: state.clone(),
        })
        .await
        .map_err(|error| match error {
            ChannelError::NotConfigured => not_configured(),
            _ => refuse(
                StatusCode::BAD_GATEWAY,
                "connect_failed",
                "the channel could not start connecting",
            ),
        })?;
    // Kept only once the channel has agreed to start, so a refusal leaves nothing behind.
    app.db
        .put_channel_session(
            &ctx,
            &account.id,
            STATE_KEY,
            format!("{}|{state}", now_ms()).as_bytes(),
        )
        .await
        .map_err(|error| failure(&error))?;
    Ok(Json(ChannelConnectView {
        open_url: started.open_url,
    }))
}

/// `GET /v1/public/channel-callback/{kind}`: validates the one-time state and installs the
/// account the provider returned.
pub(crate) async fn callback(
    State(app): State<AppState>,
    Path(kind): Path<String>,
    Query(query): Query<Callback>,
) -> Result<Json<Connected>, Refusal> {
    let provider = connecting(&app, &kind)?;
    let connect = provider.connect().ok_or_else(unsupported)?;
    let state = query
        .state
        .as_deref()
        .filter(|value| value.len() <= MAX_STATE_BYTES)
        .ok_or_else(invalid_state)?;
    let mut parts = state.splitn(3, ':');
    let tenant = parts
        .next()
        .and_then(|value| TenantId::parse(value).ok())
        .ok_or_else(invalid_state)?;
    let account_id = parts
        .next()
        .filter(|value| !value.is_empty() && value.len() <= 128)
        .map(ChannelAccountId::new)
        .ok_or_else(invalid_state)?;
    if parts.next().is_none() {
        return Err(invalid_state());
    }
    let ctx = app
        .db
        .tenant(tenant)
        .await
        .map_err(|_| not_found("connect state"))?;
    let account = app
        .db
        .channel_account(&ctx, &account_id)
        .await
        .map_err(|error| failure(&error))?
        .filter(|account| account.provider == kind)
        .ok_or_else(|| not_found("connect state"))?;
    let stored = app
        .db
        .channel_session(&ctx, &account_id, STATE_KEY)
        .await
        .map_err(|error| failure(&error))?
        .ok_or_else(|| not_found("connect state"))?;
    let Ok(stored) = std::str::from_utf8(&stored) else {
        return Err(not_found("connect state"));
    };
    let kept = stored.split_once('|');
    let matches = kept.is_some_and(|(_, kept)| same_state(kept, state));
    // A stamp in the future is as unusable as one that ran out: only `0..=TTL` is fresh.
    let fresh = kept
        .and_then(|(created, _)| created.parse::<i64>().ok())
        .is_some_and(|created| (0..=STATE_TTL_MS).contains(&now_ms().saturating_sub(created)));
    if !fresh {
        // A state that is no use any more goes whatever is presented, so a wrong guess does not
        // leave it lying in the session.
        spend(&app, &ctx, &account_id).await?;
        return Err(not_found("connect state"));
    }
    if !matches {
        return Err(not_found("connect state"));
    }
    // One time: whatever comes next, this state is spent.
    spend(&app, &ctx, &account_id).await?;
    if query.error.is_some() {
        return Err(refuse(
            StatusCode::BAD_REQUEST,
            "oauth_denied",
            "linking the account was declined",
        ));
    }
    let install = connect
        .finish(ConnectFinish { code: query.code })
        .await
        .map_err(|error| match error {
            ChannelError::NotConfigured => not_configured(),
            ChannelError::InvalidTarget(_) => refuse(
                StatusCode::BAD_REQUEST,
                "invalid_input",
                "the provider returned nothing usable to link the account",
            ),
            _ => refuse(
                StatusCode::BAD_GATEWAY,
                "oauth_failed",
                "the provider did not complete linking the account",
            ),
        })?;
    let bound = app
        .db
        .bind_channel_address(&ctx, &account_id, &install.address)
        .await
        .map_err(|error| failure(&error))?;
    if !bound {
        return Err(refuse(
            StatusCode::CONFLICT,
            "address_conflict",
            "this account is already linked to another address on its provider",
        ));
    }
    for (key, value) in &install.session {
        app.db
            .put_channel_session(&ctx, &account_id, key, value)
            .await
            .map_err(|error| failure(&error))?;
    }
    match app.channels.connect(&ctx, &account, PairingMethod::Resume) {
        Ok(()) | Err(HubError::NotServed) => {}
        Err(error) => return Err(crate::channels::routes::hub_refusal(error)),
    }
    Ok(Json(Connected {
        account_id: account_id.to_string(),
        address: install.address,
    }))
}

/// Compares in constant time: the state is a secret of the person who started the flow.
fn same_state(expected: &str, provided: &str) -> bool {
    let key = ring::hmac::Key::new(ring::hmac::HMAC_SHA256, expected.as_bytes());
    let expected_signature = ring::hmac::sign(&key, b"channel-connect-state");
    let provided_key = ring::hmac::Key::new(ring::hmac::HMAC_SHA256, provided.as_bytes());
    ring::hmac::verify(
        &provided_key,
        b"channel-connect-state",
        expected_signature.as_ref(),
    )
    .is_ok()
}

/// Deletes the account's kept connect state.
async fn spend(
    app: &AppState,
    ctx: &jian_store::TenantCtx,
    account: &ChannelAccountId,
) -> Result<(), Refusal> {
    app.db
        .delete_channel_session(ctx, account, STATE_KEY)
        .await
        .map_err(|error| failure(&error))
}
