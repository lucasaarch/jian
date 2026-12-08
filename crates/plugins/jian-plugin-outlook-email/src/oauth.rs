//! Read and refresh the delegated Microsoft Graph token from the vault.

use jian_plugin_api::{AccountContext, HostError, PluginError, RelayCall, Secret};
use jian_protocol::relay::token::{RefreshBody, TokenPair};
use jian_protocol::relay::{ProviderId, token_refresh_path};
use serde_json::json;

use crate::{ID, error::refused};

pub(crate) async fn bearer(
    ctx: &AccountContext<'_>,
    _unused: Option<()>,
) -> Result<String, PluginError> {
    let current = ctx.secret().await?;
    let parsed = serde_json::from_str::<TokenPair>(current.expose())
        .map_err(|_| refused("Outlook credentials are unreadable; reconnect the account."))?;
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    if parsed.expires_at.is_none_or(|expires| expires > now + 120) {
        return Ok(parsed.access_token);
    }
    if parsed.refresh_token.is_none() {
        return Err(refused(
            "The Outlook sign-in expired; reconnect the account.",
        ));
    }
    let refreshed = refresh(ctx).await?;
    Ok(refreshed.access_token)
}

async fn refresh(ctx: &AccountContext<'_>) -> Result<TokenPair, PluginError> {
    let id = ProviderId::try_from(ID)
        .map_err(|_| refused("Outlook Email is not registered with the Jian relay."))?;
    let updated = ctx
        .update_secret(Box::new(move |secret| {
            Box::pin(async move {
                let latest = serde_json::from_str::<TokenPair>(secret.expose())
                    .map_err(|_| "Outlook credentials are unreadable.".to_owned())?;
                let now = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_secs() as i64)
                    .unwrap_or(0);
                if latest.expires_at.is_some_and(|expires| expires > now + 120) {
                    return Ok(secret);
                }
                let refresh_token = latest.refresh_token.as_deref().ok_or_else(|| {
                    "The Outlook sign-in expired; reconnect the account.".to_owned()
                })?;
                let value = ctx
                    .relay(RelayCall {
                        path: token_refresh_path(&id),
                        body: json!(RefreshBody {
                            refresh_token: refresh_token.to_owned()
                        }),
                    })
                    .await
                    .map_err(|e| match e {
                        PluginError::Host(HostError::RelayRefused { message, .. }) => message,
                        _ => "The Jian relay could not refresh Outlook sign-in.".to_owned(),
                    })?;
                let tokens: TokenPair = serde_json::from_value(value).map_err(|_| {
                    "The Jian relay returned unreadable Outlook credentials.".to_owned()
                })?;
                serde_json::to_string(&tokens)
                    .map(Secret::new)
                    .map_err(|_| "Outlook credentials could not be stored.".to_owned())
            })
        }))
        .await?;
    if !updated {
        return Err(refused(
            "Outlook credentials are missing; reconnect the account.",
        ));
    }
    let latest = ctx.secret().await?;
    serde_json::from_str(latest.expose())
        .map_err(|_| refused("Outlook credentials are unreadable; reconnect the account."))
}
