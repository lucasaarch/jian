//! Signing in to a provider that has an OAuth sign-in: `POST
//! /v1/providers/{provider}/sign-in/start` and `.../complete`, and the device-code form. Only the
//! tokens' own vault entry holds what comes back; no answer shows them.

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use jian_core::{AccountMode, ProviderKind};
use jian_llm::{DeviceSignIn, LlmError, SignIn, SignInTokens};
use jian_protocol::providers::{
    CompleteSignIn, DeviceSignInStarted, DeviceSignInStatus, ProviderAccountSummary, SignInStarted,
    StartDeviceSignIn,
};
use jian_store::secrets::{RefreshError, Secret};
use jian_store::{
    NewProviderAccount, ProviderAccount, StoreError, TenantCtx, TenantId, provider_secret_owner,
};
use std::time::Duration;

use crate::AppState;
use crate::http::auth::Principal;
use crate::http::{Refusal, not_found, refuse, require_owner, store_failure, tenant_ctx};
use crate::llm::providers::summary;

fn invalid(message: &str) -> Refusal {
    refuse(StatusCode::BAD_REQUEST, "invalid_input", message)
}

/// The provider a sign-in route names, and how it signs in. A provider with no OAuth sign-in has
/// none to start.
fn provider_of(name: &str) -> Result<(ProviderKind, SignIn), Refusal> {
    let kind = ProviderKind::parse(name).ok_or_else(|| invalid("unknown provider"))?;
    let sign_in = jian_llm::capabilities(kind)
        .sign_in
        .filter(|_| jian_llm::capabilities(kind).signs_in_by_oauth(AccountMode::Subscription))
        .ok_or_else(|| invalid("this provider has no sign-in"))?;
    Ok((kind, sign_in))
}

/// What a failed sign-in step says to the caller. The provider's own text never goes this far.
fn failure(error: &LlmError, service: &str) -> Refusal {
    match error {
        LlmError::InvalidRequest(message) => invalid(message),
        LlmError::Config(message) => {
            tracing::error!(%error, "the sign-in is not set up");
            refuse(StatusCode::INTERNAL_SERVER_ERROR, "internal", message)
        }
        other => refuse(
            StatusCode::BAD_GATEWAY,
            "provider_unavailable",
            &format!("{service} could not be reached to sign in: {other}"),
        ),
    }
}

/// `POST /v1/providers/{provider}/sign-in/start`.
pub(crate) async fn start(
    State(app): State<AppState>,
    principal: Principal,
    Path(provider): Path<String>,
) -> Result<Json<SignInStarted>, Refusal> {
    require_owner(&principal)?;
    let (kind, sign_in) = provider_of(&provider)?;
    let login = app
        .llm
        .sign_in(kind)
        .and_then(|auth| auth.begin())
        .map_err(|error| failure(&error, sign_in.service))?;
    app.llm.logins.keep(
        &principal.tenant,
        &login.state,
        Secret::new(login.verifier.as_str()),
    );
    Ok(Json(SignInStarted {
        authorize_url: login.url,
        state: login.state,
    }))
}

/// `POST /v1/providers/{provider}/sign-in/device/start`: issues a short code and polls until the
/// provider approves.
pub(crate) async fn start_device(
    State(app): State<AppState>,
    principal: Principal,
    Path(provider): Path<String>,
    axum::Json(body): axum::Json<StartDeviceSignIn>,
) -> Result<Json<DeviceSignInStarted>, Refusal> {
    require_owner(&principal)?;
    let (kind, sign_in) = provider_of(&provider)?;
    let label = body
        .label
        .map(|label| label.trim().to_owned())
        .filter(|label| !label.is_empty());
    if label
        .as_ref()
        .is_some_and(|label| label.chars().count() > 60)
    {
        return Err(invalid("the account name must be 60 characters or fewer"));
    }
    let login = app
        .llm
        .sign_in(kind)
        .map_err(|error| failure(&error, sign_in.service))?
        .begin_device()
        .await
        .map_err(|error| failure(&error, sign_in.service))?;
    let started = DeviceSignInStarted {
        login_id: login.id.clone(),
        verification_url: login.verification_url.clone(),
        user_code: login.user_code.clone(),
    };
    app.llm
        .logins
        .keep_device(&principal.tenant, &started.login_id);
    tokio::spawn(poll_device_login(
        app,
        principal.tenant,
        kind,
        sign_in,
        login,
        label,
    ));
    Ok(Json(started))
}

/// `GET /v1/providers/{provider}/sign-in/device/{id}`: the current device sign-in's safe public
/// status.
pub(crate) async fn device_status(
    State(app): State<AppState>,
    principal: Principal,
    Path((provider, login_id)): Path<(String, String)>,
) -> Result<Json<DeviceSignInStatus>, Refusal> {
    require_owner(&principal)?;
    provider_of(&provider)?;
    app.llm
        .logins
        .device_status(&principal.tenant, &login_id)
        .map(Json)
        .ok_or_else(|| not_found("sign-in"))
}

async fn poll_device_login(
    app: AppState,
    tenant: TenantId,
    kind: ProviderKind,
    sign_in: SignIn,
    login: DeviceSignIn,
    label: Option<String>,
) {
    let login_id = login.id.clone();
    let service = sign_in.service;
    let Ok(auth) = app.llm.sign_in(kind) else {
        app.llm.logins.fail_device(&tenant, &login_id, service);
        return;
    };
    let deadline = tokio::time::Instant::now() + Duration::from_mins(15);
    loop {
        if tokio::time::Instant::now() >= deadline {
            app.llm.logins.fail_device(&tenant, &login_id, service);
            return;
        }
        tokio::select! {
            () = app.shutdown.cancelled() => return,
            () = tokio::time::sleep(login.interval) => {}
        }
        match auth.poll_device(&login).await {
            Ok(None) => {}
            Ok(Some(tokens)) => {
                match save_device_account(&app, &tenant, kind, service, label, &tokens).await {
                    Ok(account) => app.llm.logins.connect_device(&tenant, &login_id, account),
                    Err(_) => app.llm.logins.fail_device(&tenant, &login_id, service),
                }
                return;
            }
            Err(error) => {
                tracing::warn!(%error, "the device sign-in failed");
                app.llm.logins.fail_device(&tenant, &login_id, service);
                return;
            }
        }
    }
}

async fn save_device_account(
    app: &AppState,
    tenant: &TenantId,
    kind: ProviderKind,
    service: &str,
    label: Option<String>,
    tokens: &SignInTokens,
) -> Result<ProviderAccountSummary, Refusal> {
    let ctx = tenant_ctx(app, tenant).await?;
    let account = if let Some(identity) = tokens.identity()
        && let Some(account) = renew(app, &ctx, kind, &identity, tokens).await?
    {
        account
    } else {
        let new = NewProviderAccount {
            provider: kind,
            mode: AccountMode::Subscription,
            label: label.unwrap_or_else(|| service.to_owned()),
            base_url: None,
            key: Some(Secret::new(tokens.to_secret().as_str())),
        };
        app.db
            .create_provider_account(&ctx, &new)
            .await
            .map_err(|error| match error {
                StoreError::InvalidProvider(message) => invalid(message),
                other => store_failure(&other),
            })?
    };
    let account = app
        .db
        .activate_provider_account(&ctx, &account.id)
        .await
        .map_err(|error| store_failure(&error))?
        .ok_or_else(|| not_found("provider account"))?;
    Ok(summary(app, &ctx, account).await)
}

/// The tenant's account of this provider and identity, if it has one, with its tokens replaced
/// (and `needs_login` cleared with them). The swap runs under the vault's row lock, so it cannot
/// interleave with a refresh that would write the old refresh token back.
async fn renew(
    app: &AppState,
    ctx: &TenantCtx,
    kind: ProviderKind,
    identity: &str,
    tokens: &SignInTokens,
) -> Result<Option<ProviderAccount>, Refusal> {
    let accounts = app
        .db
        .provider_accounts(ctx)
        .await
        .map_err(|error| store_failure(&error))?;
    for account in accounts {
        if account.provider != kind || account.mode != AccountMode::Subscription {
            continue;
        }
        let Ok(Some(stored)) = app.db.provider_key(ctx, &account.id).await else {
            continue;
        };
        let same = SignInTokens::parse(stored.expose())
            .is_ok_and(|old| old.identity().as_deref() == Some(identity));
        if !same {
            continue;
        }
        let fresh = Secret::new(tokens.to_secret().as_str());
        let swapped = app
            .db
            .vault()
            .refresh(ctx, &provider_secret_owner(&account.id), |_| async move {
                Ok::<_, std::convert::Infallible>(fresh)
            })
            .await;
        return match swapped {
            Ok(true) => Ok(Some(account)),
            // Revoked between the read and the lock: the sign-in makes a new account.
            Ok(false) => Ok(None),
            Err(RefreshError::Store(error)) => Err(store_failure(&error)),
            Err(RefreshError::Transform(never)) => match never {},
        };
    }
    Ok(None)
}

/// `POST /v1/providers/{provider}/sign-in/complete`: 201 with the new, inactive account; 200 with
/// the account that was already this identity, its tokens renewed.
pub(crate) async fn complete(
    State(app): State<AppState>,
    principal: Principal,
    Path(provider): Path<String>,
    Json(body): Json<CompleteSignIn>,
) -> Result<(StatusCode, Json<ProviderAccountSummary>), Refusal> {
    require_owner(&principal)?;
    let (kind, sign_in) = provider_of(&provider)?;
    // Taken before anything else: a state is good for one try, whatever comes of it.
    let verifier = app
        .llm
        .logins
        .take(&principal.tenant, &body.state)
        .ok_or_else(|| invalid("this sign-in is unknown or has expired; start again"))?;
    let code = jian_llm::pasted_code(&body.code, &body.state, sign_in.service)
        .map_err(|error| failure(&error, sign_in.service))?;
    if code.is_empty() {
        return Err(invalid("the sign-in has no code"));
    }
    let tokens = app
        .llm
        .sign_in(kind)
        .map_err(|error| failure(&error, sign_in.service))?
        .exchange(&code, verifier.expose())
        .await
        .map_err(|error| failure(&error, sign_in.service))?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    // The same identity signing in again gets its tokens replaced, not a second entry.
    if let Some(identity) = tokens.identity()
        && let Some(account) = renew(&app, &ctx, kind, &identity, &tokens).await?
    {
        return Ok((StatusCode::OK, Json(summary(&app, &ctx, account).await)));
    }
    let new = NewProviderAccount {
        provider: kind,
        mode: AccountMode::Subscription,
        label: body.label.unwrap_or_else(|| sign_in.service.to_owned()),
        base_url: body.base_url,
        key: Some(Secret::new(tokens.to_secret().as_str())),
    };
    let account =
        app.db
            .create_provider_account(&ctx, &new)
            .await
            .map_err(|error| match error {
                StoreError::InvalidProvider(message) => invalid(message),
                other => store_failure(&other),
            })?;
    Ok((
        StatusCode::CREATED,
        Json(summary(&app, &ctx, account).await),
    ))
}
