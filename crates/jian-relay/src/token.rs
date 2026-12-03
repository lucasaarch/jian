//! Tokens on request: the refresh of a pair the gateway holds, and the short-lived access token
//! the relay mints for a bound external id.

use axum::Json;
use axum::extract::{Path, State};
use axum::http::HeaderMap;
use jian_protocol::relay::RefusalCode;
use jian_protocol::relay::token::{AccessToken, AccessTokenBody, RefreshBody, TokenPair};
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

/// `POST /v1/token/{provider}/access`: a short-lived token for an external id bound to the
/// caller's key and tenant. Unlike a refresh token, an external id is no secret (it shows in
/// URLs and webhooks), so the binding is what entitles the caller: any other key or tenant is
/// refused as `not_bound` before the provider is asked. The token goes to the caller and is
/// dropped here.
pub(crate) async fn access(
    State(relay): State<RelayState>,
    Path(provider): Path<String>,
    headers: HeaderMap,
    Json(body): Json<AccessTokenBody>,
) -> Result<Json<AccessToken>, ApiError> {
    let relay = relay.inner();
    let key = relay.caller(&headers).await?;
    let (id, provider, ctx) = relay.provider(&provider)?;
    if !relay
        .store
        .is_bound(&key, &body.tenant, &id, &body.external_id)
        .await?
    {
        return Err(ApiError::refused(
            RefusalCode::NotBound,
            "the external id is not bound to this key and tenant",
        ));
    }
    Ok(Json(provider.mint_access(&ctx, &body.external_id).await?))
}
