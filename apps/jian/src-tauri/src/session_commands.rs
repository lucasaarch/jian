//! The panel's view of the session: the Tauri commands and the `session_changed` event.

use std::sync::Mutex;

use tauri::{AppHandle, Emitter as _, State};
use tauri_plugin_opener::OpenerExt as _;
use tokio_util::sync::CancellationToken;

use crate::login;
use crate::session::{SessionView, Store, sign_in_own};

const CHANGED: &str = "session_changed";

fn changed(app: &AppHandle, view: Option<SessionView>) {
    if let Err(error) = app.emit(CHANGED, view) {
        tracing::warn!(%error, "the panel was not told the session changed");
    }
}

async fn current(app: &AppHandle, store: &Store) -> Option<SessionView> {
    let before = store.current();
    let session = login::refresh_gateway(store, login::CLOUD_URL).await;
    let view = session.as_ref().map(SessionView::from);
    if before != session {
        changed(app, view.clone());
    }
    view
}

/// The session the panel signs with, or none when it has to show Welcome. A Cloud session asks
/// where its gateway is now before the panel starts connecting.
#[tauri::command]
pub async fn session_current(
    app: AppHandle,
    store: State<'_, Store>,
) -> Result<Option<SessionView>, String> {
    Ok(current(&app, &store).await)
}

/// Checks the Cloud's current gateway after the panel cannot reach its saved address.
#[tauri::command]
pub async fn session_refresh_gateway(
    app: AppHandle,
    store: State<'_, Store>,
) -> Result<Option<SessionView>, String> {
    Ok(current(&app, &store).await)
}

/// The Cloud sign-in in progress, if any: one at a time, so a new one ends the old.
#[derive(Default)]
pub struct Login(Mutex<Option<CancellationToken>>);

/// Opens the Cloud's sign-in page in the browser and waits for the person to come back.
#[tauri::command]
pub async fn session_sign_in(
    app: AppHandle,
    store: State<'_, Store>,
    login_state: State<'_, Login>,
) -> Result<SessionView, String> {
    let cancel = CancellationToken::new();
    if let Some(old) = login_state
        .0
        .lock()
        .map_err(|_| "Sign-in is not available.")?
        .replace(cancel.clone())
    {
        old.cancel();
    }
    let opener = app.clone();
    let result = login::sign_in(
        &store,
        login::CLOUD_URL,
        move |url| {
            opener
                .opener()
                .open_url(url, None::<&str>)
                .map_err(|_| "The browser could not be opened.".to_owned())
        },
        &cancel,
    )
    .await;
    let view = SessionView::from(&result?);
    changed(&app, Some(view.clone()));
    Ok(view)
}

/// The person gave up waiting for the browser.
#[tauri::command]
pub fn session_cancel_sign_in(login_state: State<'_, Login>) {
    if let Some(cancel) = login_state.0.lock().ok().and_then(|mut c| c.take()) {
        cancel.cancel();
    }
}

/// Signs in to a server of the person's own with its owner token.
#[tauri::command]
pub async fn session_set_own(
    app: AppHandle,
    store: State<'_, Store>,
    gateway_url: String,
    token: String,
) -> Result<SessionView, String> {
    let session = sign_in_own(&store, &gateway_url, &token).await?;
    let view = SessionView::from(&session);
    changed(&app, Some(view.clone()));
    Ok(view)
}

/// The Cloud rejected the session token: forget it locally and show Welcome.
#[tauri::command]
pub fn session_clear(app: AppHandle, store: State<'_, Store>) {
    store.expired();
    changed(&app, None);
}

/// Revokes a Cloud refresh family on explicit sign-out, then forgets this computer's session.
#[tauri::command]
pub async fn session_sign_out(app: AppHandle, store: State<'_, Store>) -> Result<(), String> {
    if let Err(error) = login::revoke_refresh_token(&store, login::CLOUD_URL).await {
        tracing::warn!(%error, "the Cloud session could not be revoked during sign-out");
    }
    store.expired();
    changed(&app, None);
    Ok(())
}
