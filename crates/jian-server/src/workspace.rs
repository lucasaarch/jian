//! What the agent, thread and message routes share: which account the caller writes as, the
//! agent or thread a path names, how a store answer becomes a status, the wire form of each store type, and how a change reaches the
//! sockets. Whoever is signed in to a home sees all of it, so a thread's events go to the
//! tenant's one feed of threads.

use axum::http::StatusCode;
use jian_core::MessagePart;
use jian_protocol::client::{DeltaPayload, Topic};
use jian_protocol::threads::{
    AgentSummary, AuthorView, MessagePartView, MessageView, ThreadOrigin, ThreadSummary,
};
use jian_store::{
    AccountId, Agent, AgentId, Author, Message, StoreError, TenantCtx, Thread, ThreadId,
};

use crate::AppState;
use crate::auth::Principal;
use crate::events::EventBus;
use crate::http::{Refusal, forbidden, internal, not_found, refuse, store_failure};

/// How many rows a page holds when the caller does not say.
pub(crate) const DEFAULT_PAGE: u32 = 50;

/// The account the caller writes as: whoever signed in, or the owner's stable identity for the
/// owner's token. A machine's token with no owner writes nothing here.
pub(crate) fn acting(principal: &Principal) -> Result<AccountId, Refusal> {
    principal
        .workspace_account_id()
        .ok_or_else(|| forbidden("sign in to use agents and threads"))
}

/// The agent `id` of the home, or the 404 of one that does not exist.
pub(crate) async fn seen_agent(
    app: &AppState,
    ctx: &TenantCtx,
    id: String,
) -> Result<AgentId, Refusal> {
    let id = AgentId::new(id);
    app.db
        .agent(ctx, &id)
        .await
        .map_err(|e| failure(&e))?
        .map(|_| id)
        .ok_or_else(|| not_found("agent"))
}

/// The thread `id` of the home, or the 404 of one that does not exist.
pub(crate) async fn seen_thread(
    app: &AppState,
    ctx: &TenantCtx,
    id: String,
) -> Result<ThreadId, Refusal> {
    let id = ThreadId::new(id);
    app.db
        .thread(ctx, &id)
        .await
        .map_err(|e| failure(&e))?
        .map(|_| id)
        .ok_or_else(|| not_found("thread"))
}

/// A store failure as a refusal: 403 for what the caller sees but may not do, 400 for bad input.
pub(crate) fn failure(error: &StoreError) -> Refusal {
    match error {
        StoreError::Denied(why) => forbidden(why),
        StoreError::InvalidWorkspace(why) => refuse(StatusCode::BAD_REQUEST, "invalid_input", why),
        StoreError::Edit(why) => refuse(StatusCode::BAD_REQUEST, "invalid_edit", &why.to_string()),
        StoreError::InvalidImport(_) => internal(error),
        StoreError::Conflict(why) => refuse(StatusCode::CONFLICT, "conflict", why),
        StoreError::QuotaExceeded(what) => refuse(
            StatusCode::TOO_MANY_REQUESTS,
            "quota_exceeded",
            &format!("this workspace has used its limit of {what}"),
        ),
        StoreError::VersionConflict { current } => refuse(
            StatusCode::CONFLICT,
            "version_conflict",
            &format!("the stored version is {current}: read it again and retry"),
        ),
        StoreError::FileTooLarge { max } => refuse(
            StatusCode::PAYLOAD_TOO_LARGE,
            "file_too_large",
            &format!("a file may have at most {max} bytes"),
        ),
        StoreError::NoFileStorage => refuse(
            StatusCode::SERVICE_UNAVAILABLE,
            "no_file_storage",
            "this gateway has no place to keep files",
        ),
        other => store_failure(other),
    }
}

/// The wall clock, in Unix milliseconds, for what the store dates by an injected `now_ms`.
pub(crate) fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
}

/// A cursor, which is the store's number written as text.
pub(crate) fn cursor(text: Option<&str>) -> Result<Option<i64>, Refusal> {
    number(text, "cursor")
}

/// A message `seq` given as `before` or `after`.
pub(crate) fn number(text: Option<&str>, what: &str) -> Result<Option<i64>, Refusal> {
    text.map(str::parse::<i64>).transpose().map_err(|_| {
        refuse(
            StatusCode::BAD_REQUEST,
            "invalid_input",
            &format!("the {what} is not one this gateway gave"),
        )
    })
}

pub(crate) fn agent_view(agent: &Agent) -> AgentSummary {
    AgentSummary {
        id: agent.id.to_string(),
        name: agent.name.clone(),
        description: agent.description.clone(),
        avatar: agent.avatar.clone(),
        created_by: agent.created_by.to_string(),
        can_manage: true,
        role: agent.role.map(|role| role.as_str().to_owned()),
        instructions: Some(agent.instructions.clone()),
        archived: agent.archived,
        created_at: agent.created_at.clone(),
        updated_at: agent.updated_at.clone(),
    }
}

pub(crate) fn thread_view(thread: &Thread) -> ThreadSummary {
    ThreadSummary {
        id: thread.id.to_string(),
        seq: thread.seq,
        kind: thread.kind.as_str().to_owned(),
        title: thread.title.clone(),
        created_by: thread.created_by.as_ref().map(ToString::to_string),
        origin: thread.origin.as_ref().map(|o| ThreadOrigin {
            agent_id: o.agent.to_string(),
            channel: o.channel.clone(),
            external_id: o.external_id.clone(),
        }),
        created_at: thread.created_at.clone(),
        last_message_at: thread.last_message_at.clone(),
        parent_thread_id: thread.parent.as_ref().map(ToString::to_string),
        agents: thread.agents.iter().map(ToString::to_string).collect(),
    }
}

pub(crate) fn part_view(part: &MessagePart) -> MessagePartView {
    match part {
        MessagePart::Text(text) => MessagePartView::Text { text: text.clone() },
        MessagePart::ToolCall { id, name, input } => MessagePartView::ToolCall {
            id: id.clone(),
            name: name.clone(),
            input: input.clone(),
        },
        MessagePart::ToolResult {
            id,
            text,
            is_error,
            ms,
        } => MessagePartView::ToolResult {
            id: id.clone(),
            text: text.clone(),
            is_error: *is_error,
            ms: *ms,
        },
        MessagePart::File {
            id,
            name,
            mime,
            size,
            kind,
        } => MessagePartView::File {
            id: id.clone(),
            name: name.clone(),
            mime: mime.clone(),
            size: *size,
            kind: kind.as_str().to_owned(),
        },
        MessagePart::Legacy { kind, json } => MessagePartView::Legacy {
            kind: kind.clone(),
            json: json.clone(),
        },
    }
}

pub(crate) fn message_view(message: &Message) -> MessageView {
    let (id, label) = match &message.author {
        Author::Member(account) => (Some(account.to_string()), None),
        Author::Agent(agent) => (Some(agent.to_string()), None),
        Author::External { id, label } => (Some(id.clone()), Some(label.clone())),
        Author::System => (None, None),
    };
    MessageView {
        id: message.id.to_string(),
        thread_id: message.thread.to_string(),
        seq: message.seq,
        author: AuthorView {
            kind: message.author.kind().to_owned(),
            id,
            label,
        },
        parts: message.parts.iter().map(part_view).collect(),
        reply_to: message.reply_to.as_ref().map(ToString::to_string),
        client_key: message.client_key.clone(),
        created_at: message.created_at.clone(),
        edited_at: message.edited_at.clone(),
        deleted: message.deleted,
    }
}

/// Sends `payload` to whoever follows the home's threads.
pub(crate) async fn announce(app: &AppState, ctx: &TenantCtx, payload: DeltaPayload) {
    announce_with(app.events.as_ref(), ctx, payload).await;
}

/// [`announce`] for what holds a bus but no [`AppState`], as a job does.
pub(crate) async fn announce_with(events: &dyn EventBus, ctx: &TenantCtx, payload: DeltaPayload) {
    events.publish(ctx.id(), Topic::Threads, payload).await;
}

/// A thread as it is now, for a `thread.updated` after a change.
pub(crate) async fn announce_thread(app: &AppState, ctx: &TenantCtx, thread: &ThreadId) {
    match app.db.thread(ctx, thread).await {
        Ok(Some(found)) => {
            let payload = DeltaPayload::ThreadUpdated(thread_view(&found));
            announce(app, ctx, payload).await;
        }
        Ok(None) => {}
        Err(error) => tracing::warn!(%error, "could not read a thread to announce it"),
    }
}
