//! What an artifact route says in wire form, and how a change reaches the home's sockets.
//!
//! Every artifact of a home is its owner's, so its events go to the tenant's one feed of
//! artifacts. The content is not in a delta: a client reads the version it wants.

use jian_protocol::artifacts::{
    ArtifactAuthorView, ArtifactFolderView, ArtifactGone, ArtifactVersionInfoView,
    ArtifactVersionView, ArtifactVersioned, ArtifactView,
};
use jian_protocol::client::{DeltaPayload, Topic};
use jian_store::{
    Artifact, ArtifactAuthor, ArtifactFolder, ArtifactVersion, ArtifactVersionInfo, TenantCtx,
};

use crate::AppState;
use crate::events::bus::EventBus;

fn author_view(author: &ArtifactAuthor) -> ArtifactAuthorView {
    let (kind, id) = match author {
        ArtifactAuthor::Agent(id) => ("agent", Some(id.to_string())),
        ArtifactAuthor::Owner => ("member", None),
    };
    ArtifactAuthorView {
        kind: kind.to_owned(),
        id,
    }
}

pub(crate) fn artifact_view(artifact: &Artifact) -> ArtifactView {
    ArtifactView {
        id: artifact.id.to_string(),
        kind: artifact.kind.as_str().to_owned(),
        title: artifact.title.clone(),
        folder_id: artifact.folder.as_ref().map(ToString::to_string),
        pinned: artifact.pinned,
        thread_id: artifact.thread.as_ref().map(ToString::to_string),
        project_id: artifact.project.as_ref().map(ToString::to_string),
        created_by: author_view(&artifact.created_by),
        version: artifact.version,
        visibility: artifact.visibility.as_str().to_owned(),
        has_password: artifact.has_password,
        created_at: artifact.created_at.clone(),
        updated_at: artifact.updated_at.clone(),
    }
}

pub(crate) fn version_view(version: &ArtifactVersion) -> ArtifactVersionView {
    ArtifactVersionView {
        artifact_id: version.artifact.to_string(),
        version: version.version,
        content: version.content.clone(),
        tweaks: version.tweaks.clone(),
        author: author_view(&version.author),
        created_at: version.created_at.clone(),
    }
}

pub(crate) fn version_info_view(info: &ArtifactVersionInfo) -> ArtifactVersionInfoView {
    ArtifactVersionInfoView {
        version: info.version,
        author: author_view(&info.author),
        chars: info.chars,
        created_at: info.created_at.clone(),
    }
}

pub(crate) fn folder_view(folder: &ArtifactFolder) -> ArtifactFolderView {
    ArtifactFolderView {
        id: folder.id.to_string(),
        name: folder.name.clone(),
        created_at: folder.created_at.clone(),
    }
}

async fn send(events: &dyn EventBus, ctx: &TenantCtx, payload: DeltaPayload) {
    events.publish(ctx.id(), Topic::Artifacts, payload).await;
}

/// `artifact.created`.
pub(crate) async fn announce_created(app: &AppState, ctx: &TenantCtx, artifact: &Artifact) {
    announce_created_with(app.events.as_ref(), ctx, artifact).await;
}

/// [`announce_created`] for what holds a bus but no [`AppState`], as a run does.
pub(crate) async fn announce_created_with(
    events: &dyn EventBus,
    ctx: &TenantCtx,
    artifact: &Artifact,
) {
    send(
        events,
        ctx,
        DeltaPayload::ArtifactCreated(artifact_view(artifact)),
    )
    .await;
}

/// `artifact.updated` after a change of title, folder, pin or public link.
pub(crate) async fn announce_updated(app: &AppState, ctx: &TenantCtx, artifact: &Artifact) {
    announce_updated_with(app.events.as_ref(), ctx, artifact).await;
}

/// [`announce_updated`] for what holds a bus but no [`AppState`], as a run does. Neither carries
/// a link or a password.
pub(crate) async fn announce_updated_with(
    events: &dyn EventBus,
    ctx: &TenantCtx,
    artifact: &Artifact,
) {
    send(
        events,
        ctx,
        DeltaPayload::ArtifactUpdated(artifact_view(artifact)),
    )
    .await;
}

/// `artifact.version`. `artifact` is read after the write, so its `version` is the one in
/// `written`.
pub(crate) async fn announce_version(
    events: &dyn EventBus,
    ctx: &TenantCtx,
    artifact: &Artifact,
    written: &ArtifactVersion,
) {
    let payload = DeltaPayload::ArtifactVersion(ArtifactVersioned {
        artifact: artifact_view(artifact),
        version: written.version,
        author: author_view(&written.author),
    });
    send(events, ctx, payload).await;
}

/// `artifact.deleted`.
pub(crate) async fn announce_gone(app: &AppState, ctx: &TenantCtx, artifact: &Artifact) {
    announce_gone_with(app.events.as_ref(), ctx, &artifact.id).await;
}

/// [`announce_gone`] for a listener that holds an event bus but no [`AppState`].
pub(crate) async fn announce_gone_with(
    events: &dyn EventBus,
    ctx: &TenantCtx,
    id: &jian_store::ArtifactId,
) {
    send(
        events,
        ctx,
        DeltaPayload::ArtifactDeleted(ArtifactGone {
            artifact_id: id.to_string(),
        }),
    )
    .await;
}
