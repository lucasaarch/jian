//! What reaches a project's routes in wire form, and how a change reaches the home's sockets: the
//! tenant's one feed of projects.

use jian_protocol::client::{DeltaPayload, Topic};
use jian_protocol::projects::{
    ProjectFileChange, ProjectFileView, ProjectGone, ProjectRepositoryView, ProjectThreadChange,
    ProjectView,
};
use jian_store::{Project, ProjectFile, ProjectId, ProjectRepository, TenantCtx, ThreadId};

use crate::AppState;

pub(crate) fn repository_view(repository: &ProjectRepository) -> ProjectRepositoryView {
    ProjectRepositoryView {
        id: repository.id.clone(),
        url: repository.url.clone(),
        default_branch: repository.default_branch.clone(),
        created_at: repository.created_at.clone(),
    }
}

pub(crate) fn project_view(project: &Project) -> ProjectView {
    ProjectView {
        id: project.id.to_string(),
        name: project.name.clone(),
        description: project.description.clone(),
        instructions: project.instructions.clone(),
        icon: project.icon.clone(),
        color: project.color.clone(),
        repositories: project.repositories.iter().map(repository_view).collect(),
        created_by: project.created_by.to_string(),
        created_at: project.created_at.clone(),
        updated_at: project.updated_at.clone(),
    }
}

pub(crate) fn file_view(file: &ProjectFile) -> ProjectFileView {
    ProjectFileView {
        id: file.id.to_string(),
        project_id: file.project.to_string(),
        name: file.name.clone(),
        size_bytes: file.size_bytes,
        mime: file.mime.clone(),
        sha256: file.sha256.clone(),
        uploaded_by: file.uploaded_by.to_string(),
        created_at: file.created_at.clone(),
    }
}

async fn send(app: &AppState, ctx: &TenantCtx, payload: DeltaPayload) {
    app.events.publish(ctx.id(), Topic::Projects, payload).await;
}

/// `project.updated`.
pub(crate) async fn announce_updated(app: &AppState, ctx: &TenantCtx, project: &Project) {
    send(
        app,
        ctx,
        DeltaPayload::ProjectUpdated(project_view(project)),
    )
    .await;
}

/// `project.deleted`.
pub(crate) async fn announce_gone(app: &AppState, ctx: &TenantCtx, project: &ProjectId) {
    let payload = DeltaPayload::ProjectDeleted(ProjectGone {
        project_id: project.to_string(),
    });
    send(app, ctx, payload).await;
}

/// `project.file.added` or `project.file.removed`.
pub(crate) async fn announce_file(
    app: &AppState,
    ctx: &TenantCtx,
    file: &ProjectFile,
    added: bool,
) {
    let change = ProjectFileChange {
        project_id: file.project.to_string(),
        file: file_view(file),
    };
    let payload = if added {
        DeltaPayload::ProjectFileAdded(change)
    } else {
        DeltaPayload::ProjectFileRemoved(change)
    };
    send(app, ctx, payload).await;
}

/// `project.thread.changed`: a thread came into the project or left it.
pub(crate) async fn announce_thread(
    app: &AppState,
    ctx: &TenantCtx,
    project: &ProjectId,
    thread: &ThreadId,
    linked: bool,
) {
    let payload = DeltaPayload::ProjectThreadChanged(ProjectThreadChange {
        project_id: project.to_string(),
        thread_id: thread.to_string(),
        linked,
    });
    send(app, ctx, payload).await;
}
