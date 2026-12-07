use serde::Serialize;
use tauri::{Manager, ResourceId};
use tauri_plugin_updater::UpdaterExt;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UpdateMetadata {
    rid: ResourceId,
    current_version: String,
    version: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    body: Option<String>,
    raw_json: serde_json::Value,
}

#[tauri::command]
pub(crate) async fn desktop_preview_update(
    webview: tauri::Webview,
) -> Result<Option<UpdateMetadata>, String> {
    let Some(tag) = jian_remote::update::newest_desktop_release()
        .await
        .map_err(|error| error.to_string())?
    else {
        return Ok(None);
    };
    // The release lookup returns only a version tag. The updater keeps its configured signing key
    // and verifies the download with that key, regardless of which channel was selected.
    let manifest = url::Url::parse(&format!(
        "https://github.com/{}/releases/download/{tag}/latest.json",
        jian_remote::update::REPOSITORY
    ))
    .map_err(|error| error.to_string())?;
    let candidate = webview
        .updater_builder()
        .endpoints(vec![manifest])
        .and_then(|builder| builder.timeout(std::time::Duration::from_secs(15)).build())
        .map_err(|error| error.to_string())?
        .check()
        .await
        .map_err(|error| error.to_string())?;
    Ok(candidate.map(|update| UpdateMetadata {
        current_version: update.current_version.clone(),
        version: update.version.clone(),
        body: update.body.clone(),
        raw_json: update.raw_json.clone(),
        rid: webview.resources_table().add(update),
    }))
}
