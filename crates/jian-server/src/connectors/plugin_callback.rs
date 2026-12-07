//! `GET /v1/public/plugin-callback`: the page a service, or the relay, sends the person's browser
//! back to after a plugin's sign-in. It is the `return_to` of every connect the panel starts.
//!
//! It carries no token. The `state` in its query is the connect's reference, which names the
//! tenant to look in; the pending connect found there under that exact reference, taken once and
//! within its ten minutes, is the only thing that lets the page finish anything. Nothing else of
//! the query is trusted: the rest goes to the plugin as what came back, and the plugin checks it
//! (the code is swapped with the verifier the attempt kept). A state that is unknown, used,
//! expired, malformed or another tenant's all read alike, as a link that is no longer valid.
//!
//! The page is small and self-contained, in plain words, and says nothing of what the query held:
//! no code, handle or token is written in it or logged.

use axum::extract::{RawQuery, State};
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use jian_plugin_api::ConnectFinish;
use serde_json::{Map, Value};

use crate::AppState;
use crate::connectors::plugin_connect::{Unfinished, complete, tenant_of};

/// The longest query the page reads, in bytes: an OAuth redirect is far shorter.
const MAX_QUERY_BYTES: usize = 8 * 1024;

/// What a state that finds nothing reads as, whichever check it failed.
const GONE: &str = "This sign-in link is not valid any more: it was already used, it expired, or \
                    it was never started here.";

/// `GET /v1/public/plugin-callback`.
pub(crate) async fn callback(State(app): State<AppState>, RawQuery(query): RawQuery) -> Response {
    match land(&app, query.as_deref().unwrap_or_default()).await {
        Ok(name) => page(
            StatusCode::OK,
            &format!("Connected to {name}"),
            "You can close this tab and go back to Jian.",
        ),
        Err(why) => page(
            why.status,
            "Could not connect",
            &format!(
                "{} Close this tab and start again from Jian.",
                sentence(&why.message)
            ),
        ),
    }
}

/// A 400, as the relay's own callback answers a state it refuses: the page is for a person, and
/// there is no resource here to be missing.
fn gone() -> Unfinished {
    Unfinished::new(StatusCode::BAD_REQUEST, "invalid_state", GONE)
}

/// Finds the attempt the state names, takes it and lets its plugin finish. Answers the plugin's
/// name for the page.
async fn land(app: &AppState, query: &str) -> Result<&'static str, Unfinished> {
    if query.len() > MAX_QUERY_BYTES {
        return Err(gone());
    }
    let pairs: Vec<(String, String)> = url::form_urlencoded::parse(query.as_bytes())
        .into_owned()
        .collect();
    let value = |name: &str| {
        let mut found = pairs.iter().filter(|(key, _)| key == name);
        match (found.next(), found.next()) {
            (Some((_, value)), None) => Some(value.clone()),
            _ => None,
        }
    };
    let state = value("state").ok_or_else(gone)?;
    let tenant = tenant_of(&state).ok_or_else(gone)?;
    // The tenant comes from the query, as the channels' callback's does: it only says where to
    // look, and the reference found there is what proves anything. One this database does not
    // hold reads as any other state that finds nothing.
    let ctx = app.db.tenant(tenant).await.map_err(|_| gone())?;
    let pending = app
        .db
        .take_pending_connect_by_ref(&ctx, &state)
        .await
        .map_err(|e| Unfinished::internal(&e))?
        .ok_or_else(gone)?;
    let plugin = app.plugins.plugin(&pending.plugin).ok_or_else(gone)?;
    let handle = value("handle");
    if value("code").is_none() && handle.is_none() && value("error").is_some() {
        // The person said no at the service, or it failed there: the attempt is spent all the
        // same, and the screen that waits for it is told.
        let why = Unfinished::new(
            StatusCode::BAD_REQUEST,
            "declined",
            "The sign-in was declined or did not finish at the service.",
        );
        if let Err(error) = app
            .db
            .put_connect_outcome(&ctx, plugin.id(), &state, Err(why.message.as_str()))
            .await
        {
            tracing::warn!(%error, "how a connect ended could not be kept");
        }
        return Err(why);
    }
    let params: Map<String, Value> = pairs
        .into_iter()
        .map(|(key, value)| (key, Value::String(value)))
        .collect();
    complete(
        app,
        &ctx,
        plugin.as_ref(),
        pending,
        ConnectFinish {
            account_ref: state,
            handle,
            params: Value::Object(params),
        },
    )
    .await?;
    Ok(plugin.name())
}

/// `why` as a sentence: a capital first letter and a full stop.
fn sentence(why: &str) -> String {
    let why = why.trim();
    let mut chars = why.chars();
    let mut text: String = chars
        .next()
        .map(|first| first.to_uppercase().chain(chars).collect())
        .unwrap_or_default();
    if !text.ends_with(['.', '!', '?']) {
        text.push('.');
    }
    text
}

/// The page: a title and a line, escaped, with no script, no outside resource and no referrer.
fn page(status: StatusCode, title: &str, text: &str) -> Response {
    let body = format!(
        "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\">\
         <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\
         <title>{title} · Jian</title><style>\
         body{{margin:0;min-height:100vh;display:grid;place-items:center;\
         font:16px/1.5 system-ui,-apple-system,sans-serif;background:#fafafa;color:#1a1a1a}}\
         main{{max-width:30rem;padding:2rem;text-align:center}}\
         h1{{font-size:1.25rem;margin:0 0 .5rem}}p{{margin:0;color:#555}}\
         @media (prefers-color-scheme:dark){{body{{background:#161616;color:#eee}}p{{color:#aaa}}}}\
         </style></head><body><main><h1>{title}</h1><p>{text}</p></main></body></html>",
        title = escape(title),
        text = escape(text),
    );
    (
        status,
        [
            (
                header::CONTENT_TYPE,
                HeaderValue::from_static("text/html; charset=utf-8"),
            ),
            (header::CACHE_CONTROL, HeaderValue::from_static("no-store")),
            // The address had a code or a handle in it: nothing may pass it on.
            (
                header::REFERRER_POLICY,
                HeaderValue::from_static("no-referrer"),
            ),
            (
                header::CONTENT_SECURITY_POLICY,
                HeaderValue::from_static(
                    "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
                ),
            ),
        ],
        body,
    )
        .into_response()
}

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
