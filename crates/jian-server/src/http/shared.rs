//! What the handlers of the home's routes share: the agent or thread a path names, how a store
//! answer becomes a status, and the cursors and clock they read.

use axum::http::StatusCode;
use jian_store::{AgentId, StoreError, TenantCtx, ThreadId};

use crate::AppState;
use crate::http::{Refusal, forbidden, internal, not_found, refuse, store_failure};

/// How many rows a page holds when the caller does not say.
pub(crate) const DEFAULT_PAGE: u32 = 50;

/// The agent `id` of the home, or the 404 of one that does not exist.
pub(crate) async fn seen_agent(
    app: &AppState,
    ctx: &TenantCtx,
    id: String,
) -> Result<AgentId, Refusal> {
    let id = AgentId::new(id);
    app.db
        .agent(ctx, &id)
        .await
        .map_err(|e| failure(&e))?
        .map(|_| id)
        .ok_or_else(|| not_found("agent"))
}

/// The thread `id` of the home, or the 404 of one that does not exist.
pub(crate) async fn seen_thread(
    app: &AppState,
    ctx: &TenantCtx,
    id: String,
) -> Result<ThreadId, Refusal> {
    let id = ThreadId::new(id);
    app.db
        .thread(ctx, &id)
        .await
        .map_err(|e| failure(&e))?
        .map(|_| id)
        .ok_or_else(|| not_found("thread"))
}

/// A store failure as a refusal: 403 for what the caller sees but may not do, 400 for bad input.
pub(crate) fn failure(error: &StoreError) -> Refusal {
    match error {
        StoreError::Denied(why) => forbidden(why),
        StoreError::InvalidWorkspace(why) => refuse(StatusCode::BAD_REQUEST, "invalid_input", why),
        StoreError::Edit(why) => refuse(StatusCode::BAD_REQUEST, "invalid_edit", &why.to_string()),
        StoreError::InvalidImport(_) => internal(error),
        StoreError::Conflict(why) => refuse(StatusCode::CONFLICT, "conflict", why),
        StoreError::QuotaExceeded(what) => refuse(
            StatusCode::TOO_MANY_REQUESTS,
            "quota_exceeded",
            &format!("this workspace has used its limit of {what}"),
        ),
        StoreError::VersionConflict { current } => refuse(
            StatusCode::CONFLICT,
            "version_conflict",
            &format!("the stored version is {current}: read it again and retry"),
        ),
        StoreError::FileTooLarge { max } => refuse(
            StatusCode::PAYLOAD_TOO_LARGE,
            "file_too_large",
            &format!("a file may have at most {max} bytes"),
        ),
        StoreError::NoFileStorage => refuse(
            StatusCode::SERVICE_UNAVAILABLE,
            "no_file_storage",
            "this gateway has no place to keep files",
        ),
        other => store_failure(other),
    }
}

/// The wall clock, in Unix milliseconds, for what the store dates by an injected `now_ms`.
pub(crate) fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
}

/// A cursor, which is the store's number written as text.
pub(crate) fn cursor(text: Option<&str>) -> Result<Option<i64>, Refusal> {
    number(text, "cursor")
}

/// A message `seq` given as `before` or `after`.
pub(crate) fn number(text: Option<&str>, what: &str) -> Result<Option<i64>, Refusal> {
    text.map(str::parse::<i64>).transpose().map_err(|_| {
        refuse(
            StatusCode::BAD_REQUEST,
            "invalid_input",
            &format!("the {what} is not one this gateway gave"),
        )
    })
}
