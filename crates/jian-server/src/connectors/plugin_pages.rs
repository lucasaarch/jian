//! Read-only data for a plugin-owned application page.

use std::collections::HashMap;

use axum::Json;
use axum::extract::{Path, Query, State};
use serde_json::{Map, Value};

use crate::AppState;
use crate::http::auth::Principal;
use crate::http::{Refusal, not_found, require_owner, tenant_ctx};

/// `GET /v1/plugins/{plugin}/pages/{page}`: data for one of a plugin's application pages.
pub(crate) async fn get(
    State(app): State<AppState>,
    principal: Principal,
    Path((plugin_id, page)): Path<(String, String)>,
    Query(query): Query<HashMap<String, String>>,
) -> Result<Json<Value>, Refusal> {
    require_owner(&principal)?;
    if app.plugins.plugin(&plugin_id).is_none() {
        return Err(not_found("plugin"));
    }
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let query = Value::Object(
        query
            .into_iter()
            .map(|(key, value)| (key, Value::String(value)))
            .collect::<Map<String, Value>>(),
    );
    let data = app
        .plugins
        .page_data(&app.db, &ctx, &plugin_id, &page, query)
        .await
        .map_err(|error| crate::http::shared::failure(&error))?;
    Ok(Json(data))
}
