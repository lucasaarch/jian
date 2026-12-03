//! The panel's view of the session: the Tauri commands and the `session_changed` event.

use tauri::{AppHandle, Emitter as _, State};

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
