//! `GET /v1/public/plugin-callback/{plugin}/{tenant}/{account_ref}`: where the relay sends the
//! person's browser back once they connected an account of a [`ConnectMode::Browser`] plugin, with
//! `?handle=…` added. It finishes the attempt by itself (the screen that started it only waits for
//! the account to appear) and answers a page for the person to read.
//!
//! It carries no token: the reference in the path is the bearer, minted at random by `start`,
//! good once and only for a while, and only in the tenant and for the plugin it was minted for.
//! So an unknown, used, expired reference, or one presented under another tenant or plugin, all
//! get the same not-found page, and nothing tells them apart. A visit with no handle gets that page
//! too, and one with `?error=` one page whatever the tenant and reference, so no answer says
//! whether a tenant exists. The answer is never cached and never sends the URL on as a referrer,
//! since the URL is the bearer.

use std::collections::BTreeMap;

use axum::extract::{Path, Query, State};
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use jian_store::TenantId;
use serde_json::Value;

use super::{FinishFailure, finish_pending, plugin_failure_parts};
use crate::AppState;
use crate::http::{Refusal, not_found};

/// The longest reference taken from a path: `start` mints 22 characters.
const MAX_REF_BYTES: usize = 64;
/// The longest handle passed to a plugin: the relay's are far shorter.
const MAX_HANDLE_BYTES: usize = 512;

/// `GET /v1/public/plugin-callback/{plugin}/{tenant}/{account_ref}`.
pub(crate) async fn callback(
    State(app): State<AppState>,
    Path((plugin_id, tenant, account_ref)): Path<(String, String, String)>,
    Query(mut query): Query<BTreeMap<String, String>>,
) -> Result<Response, Refusal> {
    let plugin = app
        .plugins
        .plugin(&plugin_id)
        .ok_or_else(|| not_found("plugin"))?;
    let name = plugin.name();
    let declined = query.remove("error").is_some();
    let handle = query
        .remove("handle")
        .filter(|handle| !handle.is_empty() && handle.len() <= MAX_HANDLE_BYTES);
    // A visit without a handle (a preview, a reload of a bare link) leaves the attempt as it is,
    // and gets the not-found page whether or not the tenant and the reference exist.
    let has_code = query
        .get("code")
        .is_some_and(|code| !code.is_empty() && code.len() <= 4096);
    if !declined && handle.is_none() && !has_code {
        return Ok(gone());
    }
    let ctx = match TenantId::parse(&tenant) {
        Ok(tenant) if url_safe(&account_ref) => app.db.tenant(tenant).await.ok(),
        _ => None,
    };
    if declined {
        // The service or the relay says the person did not finish: the attempt is over either
        // way. One page for every tenant and reference, so whether it existed is not told.
        if let Some(ctx) = &ctx {
            match app
                .db
                .take_pending_connect(ctx, plugin.id(), &account_ref)
                .await
            {
                Ok(Some(_)) => {
                    if let Err(error) = app
                        .db
                        .put_connect_outcome(
                            ctx,
                            plugin.id(),
                            &account_ref,
                            Err("Connecting was declined or did not finish."),
                        )
                        .await
                    {
                        tracing::warn!(%error, plugin = plugin.id(), "how a declined connect ended could not be kept");
                    }
                }
                Ok(None) => {}
                Err(error) => {
                    tracing::warn!(%error, plugin = plugin.id(), "could not spend a declined connect");
                }
            }
        }
        return Ok(page(
            StatusCode::BAD_REQUEST,
            &format!("{name} was not connected"),
            "Connecting was declined or did not finish. Go back to Jian to try again.",
        ));
    }
    let Some(ctx) = ctx else {
        return Ok(gone());
    };
    let params = Value::Object(
        query
            .into_iter()
            .map(|(key, value)| (key, Value::String(value)))
            .collect(),
    );
    Ok(
        match finish_pending(&app, &ctx, plugin, &account_ref, handle, params).await {
            Ok(_) => page(
                StatusCode::OK,
                &format!("{name} is connected"),
                &format!("{name} is connected. You can close this tab and go back to Jian."),
            ),
            Err(FinishFailure::NotFound) => gone(),
            Err(FinishFailure::Plugin(error)) => {
                let (status, _, words) = plugin_failure_parts(&error);
                page(status, &format!("{name} was not connected"), &words)
            }
            Err(FinishFailure::Store(error)) => {
                tracing::warn!(%error, plugin = plugin.id(), "could not finish a connect");
                page(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    &format!("{name} was not connected"),
                    "Jian could not finish connecting. Go back to Jian to try again.",
                )
            }
        },
    )
}

/// Whether a reference could be one `start` minted, so nothing else reaches the store.
fn url_safe(account_ref: &str) -> bool {
    !account_ref.is_empty()
        && account_ref.len() <= MAX_REF_BYTES
        && account_ref
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// The one answer for a reference that does not work here, whatever the reason.
fn gone() -> Response {
    page(
        StatusCode::NOT_FOUND,
        "This link does not work",
        "This link was already used, has expired, or was never valid. Go back to Jian to connect \
         again.",
    )
}

/// A small page of its own, with nothing to load: a title and one sentence, both escaped.
fn page(status: StatusCode, title: &str, message: &str) -> Response {
    let (title, message) = (escape(title), escape(message));
    let body = format!(
        "<!DOCTYPE html>\n<html lang=\"en\"><head><meta charset=\"utf-8\">\
         <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\
         <title>{title}</title><style>body{{font-family:system-ui,sans-serif;max-width:32rem;\
         margin:4rem auto;padding:0 1rem;line-height:1.5;color:#222}}h1{{font-size:1.4rem}}\
         </style></head><body><h1>{title}</h1><p>{message}</p></body></html>\n"
    );
    let mut response = (status, body).into_response();
    let headers = response.headers_mut();
    for (name, value) in [
        (header::CONTENT_TYPE, "text/html; charset=utf-8"),
        (header::CACHE_CONTROL, "no-store"),
        (header::REFERRER_POLICY, "no-referrer"),
        (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        (
            header::CONTENT_SECURITY_POLICY,
            "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
        ),
    ] {
        headers.insert(name, HeaderValue::from_static(value));
    }
    response
}

/// Text as HTML shows it, with nothing in it read as markup.
fn escape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            c => out.push(c),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn markup_in_a_plugins_words_is_shown_not_run() {
        assert_eq!(
            escape(r#"<script>alert("x")</script> & 'y'"#),
            "&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;y&#39;"
        );
    }
}
