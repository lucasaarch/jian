//! The files of a thread's messages: `/v1/threads/{id}/attachments*`.
//!
//! As a project's files, an upload is the raw body of a `POST` and a download is an attachment with
//! `nosniff` and a sandbox policy: what someone sent is data here, and never a page of the gateway's
//! origin. Whoever is in the thread attaches; whoever sees it reads what was sent.

use axum::Json;
use axum::body::{Body, to_bytes};
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use jian_protocol::threads::AttachmentView;
use jian_store::{AttachmentId, MAX_ATTACHMENT_BYTES, StoreError, ThreadId};
use serde::Deserialize;

use crate::AppState;
use crate::auth::Principal;
use crate::http::{Refusal, internal, not_found, refuse, tenant_ctx};
use crate::project_files::disposition;
use crate::workspace::{failure, viewer};

const MAX_UPLOAD_BODY: usize = MAX_ATTACHMENT_BYTES as usize;

#[derive(Deserialize)]
pub(crate) struct UploadQuery {
    name: Option<String>,
}

/// `POST /v1/threads/{id}/attachments?name=`: someone in the thread.
pub(crate) async fn upload(
    State(app): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
    Query(query): Query<UploadQuery>,
    headers: HeaderMap,
    body: Body,
) -> Result<(StatusCode, Json<AttachmentView>), Refusal> {
    let viewer = viewer(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let mime = headers
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok());
    // `+ 1`: a body of exactly the limit is fine, one byte more is not.
    let bytes = to_bytes(body, MAX_UPLOAD_BODY + 1).await.map_err(|_| {
        failure(&StoreError::FileTooLarge {
            max: MAX_ATTACHMENT_BYTES,
        })
    })?;
    let name = query.name.unwrap_or_default();
    let file = app
        .db
        .add_attachment(&ctx, &viewer, &ThreadId::new(id), &name, mime, &bytes)
        .await
        .map_err(|e| failure(&e))?
        .ok_or_else(|| not_found("thread"))?;
    let view = AttachmentView {
        id: file.id.to_string(),
        name: file.name,
        mime: file.mime,
        size: file.size_bytes,
        kind: file.kind.as_str().to_owned(),
    };
    Ok((StatusCode::CREATED, Json(view)))
}

/// `GET /v1/threads/{id}/attachments/{attachment_id}`: the bytes, as a download.
pub(crate) async fn download(
    State(app): State<AppState>,
    principal: Principal,
    Path((id, file)): Path<(String, String)>,
) -> Result<Response, Refusal> {
    let viewer = viewer(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let (file, bytes) = app
        .db
        .read_attachment(&ctx, &viewer, &ThreadId::new(id), &AttachmentId::new(file))
        .await
        .map_err(|error| {
            if jian_store::Database::is_missing_blob(&error) {
                refuse(
                    StatusCode::NOT_FOUND,
                    "file_bytes_missing",
                    "the bytes of this file are gone",
                )
            } else {
                failure(&error)
            }
        })?
        .ok_or_else(|| not_found("file"))?;
    let (Ok(mime), Ok(disposition)) = (
        HeaderValue::from_str(&file.mime),
        HeaderValue::from_str(&disposition(&file.name)),
    ) else {
        return Err(internal(&StoreError::InvalidWorkspace(
            "a stored file has a header that cannot be sent",
        )));
    };
    let headers = [
        (header::CONTENT_TYPE, mime),
        (header::CONTENT_DISPOSITION, disposition),
        (
            header::X_CONTENT_TYPE_OPTIONS,
            HeaderValue::from_static("nosniff"),
        ),
        (
            header::CONTENT_SECURITY_POLICY,
            HeaderValue::from_static("sandbox"),
        ),
        (
            header::CACHE_CONTROL,
            HeaderValue::from_static("private, no-store"),
        ),
    ];
    Ok((headers, bytes).into_response())
}

/// `DELETE /v1/threads/{id}/attachments/{attachment_id}`: whoever sent it, while it is in no
/// message.
pub(crate) async fn delete(
    State(app): State<AppState>,
    principal: Principal,
    Path((id, file)): Path<(String, String)>,
) -> Result<StatusCode, Refusal> {
    let viewer = viewer(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let gone = app
        .db
        .drop_attachment(&ctx, &viewer, &ThreadId::new(id), &AttachmentId::new(file))
        .await
        .map_err(|e| failure(&e))?;
    if gone {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(not_found("file"))
    }
}
