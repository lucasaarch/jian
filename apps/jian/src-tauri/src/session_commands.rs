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

/// The session the panel signs with, or none when it has to show Welcome.
#[tauri::command]
pub fn session_current(store: State<'_, Store>) -> Option<SessionView> {
    store.current().as_ref().map(SessionView::from)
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

/// The panel got a `401`, or the person signed out: forget the session and show Welcome.
#[tauri::command]
pub fn session_clear(app: AppHandle, store: State<'_, Store>) {
    store.expired();
    changed(&app, None);
}
