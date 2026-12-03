//! Tokens on request: the refresh of a pair the gateway holds.

use axum::Json;
use axum::extract::{Path, State};
use axum::http::HeaderMap;
use jian_protocol::relay::token::{RefreshBody, TokenPair};
use jian_store::secrets::Secret;

use crate::RelayState;
use crate::http::ApiError;

/// `POST /v1/token/{provider}/refresh`: a stateless pass-through that adds the app's secret,
/// which the gateway does not hold. The relay keeps neither the token it is given nor the pair it
/// answers: the gateway persists the rotated pair. Any valid key may ask; a refresh token is
/// only worth something to the one who already holds it.
pub(crate) async fn refresh(
    State(relay): State<RelayState>,
    Path(provider): Path<String>,
    headers: HeaderMap,
    Json(body): Json<RefreshBody>,
) -> Result<Json<TokenPair>, ApiError> {
    let relay = relay.inner();
    relay.caller(&headers).await?;
    let (_, provider, ctx) = relay.provider(&provider)?;
    let token = Secret::new(body.refresh_token);
    Ok(Json(provider.refresh(&ctx, &token).await?))
}
