//! Runs of an agent in a thread: `/v1/threads/{id}/runs*`.
//!
//! A thread the home does not have is a 404, and starting or stopping a run in a channel's
//! conversation is a 403. A run is a job of the
//! queue ([`crate::RUN_KIND`]); these routes only record it and ask it to stop. Nothing in a
//! run waits for a person to allow it.

pub(crate) mod auto_continue;
pub(crate) mod compact_job;
pub(crate) mod run_job;
pub(crate) mod wake_job;
pub(crate) mod working;

use axum::extract::DefaultBodyLimit;
use axum::{Router, routing};

use crate::http::MAX_SMALL_BODY;

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use jian_protocol::client::DeltaPayload;
use jian_protocol::runs::{
    ActivityKind, AgentActivity, RunStateView, RunView, RunsPage, StartRunRequest,
};
use jian_store::{
    AgentId, JobState, NewJob, Run, RunOrigin, RunState, StoreError, TenantCtx, ThreadId, Window,
};
use serde_json::json;

use crate::AppState;
use crate::agents::subagents::report_back;
use crate::events::announce::announce;
use crate::http::auth::Principal;
use crate::http::shared::failure;
use crate::http::{Refusal, forbidden, not_found, refuse, require_owner, tenant_ctx};
use crate::runs::run_job::RUN_KIND;
use jian_runtime::THREAD_COMPACT_KIND;

/// How many runs the list shows.
const LIST_LIMIT: u32 = 50;

fn state_view(state: RunState) -> RunStateView {
    match state {
        RunState::Queued => RunStateView::Queued,
        RunState::Running => RunStateView::Running,
        RunState::Waiting => RunStateView::Waiting,
        RunState::Done => RunStateView::Done,
        RunState::Failed => RunStateView::Failed,
        RunState::Stopped => RunStateView::Stopped,
    }
}

pub(crate) fn run_view(run: &Run) -> RunView {
    RunView {
        id: run.id.clone(),
        thread_id: run.thread.to_string(),
        agent_id: run.agent.to_string(),
        state: state_view(run.state),
        steps: run.steps,
        tokens: run.tokens,
        used_machine: run.used_machine,
        machine_ms: run.machine_ms,
        error: run.error.clone(),
        created_at: run.created_at.clone(),
        updated_at: run.updated_at.clone(),
        finished_at: run.finished_at.clone(),
    }
}

pub(crate) fn bad(why: &str) -> Refusal {
    refuse(StatusCode::BAD_REQUEST, "invalid_input", why)
}

/// The thread must exist (404) and be one the owner writes in (403 for a channel's
/// conversation, which is between its agent and the people outside).
pub(crate) async fn writable(
    app: &AppState,
    ctx: &TenantCtx,
    thread: &ThreadId,
) -> Result<(), Refusal> {
    match app
        .db
        .can_use_thread(ctx, thread)
        .await
        .map_err(|e| failure(&e))?
    {
        None => Err(not_found("thread")),
        Some(false) => Err(forbidden(
            "a channel's conversation is read here, not written in",
        )),
        Some(true) => Ok(()),
    }
}

/// The agent must be in the thread.
pub(crate) async fn agent_in_thread(
    app: &AppState,
    ctx: &TenantCtx,
    thread: &ThreadId,
    agent: &AgentId,
) -> Result<(), Refusal> {
    let found = app
        .db
        .thread(ctx, thread)
        .await
        .map_err(|e| failure(&e))?
        .ok_or_else(|| not_found("thread"))?;
    if found.agents.contains(agent) {
        Ok(())
    } else {
        Err(bad("that agent is not in the thread"))
    }
}

pub(crate) async fn announce_run(app: &AppState, ctx: &TenantCtx, run: &Run) {
    announce(app, ctx, DeltaPayload::RunUpdated(run_view(run))).await;
}

/// `POST /v1/threads/{id}/runs`: 202 with a new run, 200 with the one already active.
pub(crate) async fn start(
    State(app): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
    Json(body): Json<StartRunRequest>,
) -> Result<(StatusCode, Json<RunView>), Refusal> {
    require_owner(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let thread_id = ThreadId::new(id);
    writable(&app, &ctx, &thread_id).await?;
    let agent = AgentId::new(body.agent_id);
    agent_in_thread(&app, &ctx, &thread_id, &agent).await?;
    let latest = app
        .db
        .list_messages(&ctx, &thread_id, Window::Latest, 1)
        .await
        .map_err(|e| failure(&e))?
        .and_then(|page| page.items.last().map(|m| m.seq))
        .ok_or_else(|| bad("the thread has no message to answer"))?;
    if let Some(seq) = body.answers_seq {
        if !(1..=latest).contains(&seq) {
            return Err(bad("that message is not in the thread"));
        }
        // One run per message and agent, however many times it is asked.
        let (run, created) = app
            .db
            .answer_message(&ctx, &thread_id, &agent, seq)
            .await
            .map_err(|e| failure(&e))?;
        set_going(&app, &ctx, &run, created)
            .await
            .map_err(|e| failure(&e))?;
        let status = if created {
            StatusCode::ACCEPTED
        } else {
            StatusCode::OK
        };
        return Ok((status, Json(run_view(&run))));
    }
    let (run, created) = app
        .db
        .start_run(&ctx, &thread_id, &agent, latest, RunOrigin::Message)
        .await
        .map_err(|e| failure(&e))?;
    set_going(&app, &ctx, &run, created)
        .await
        .map_err(|e| failure(&e))?;
    let status = if created {
        StatusCode::ACCEPTED
    } else {
        StatusCode::OK
    };
    Ok((status, Json(run_view(&run))))
}

/// What an agent is at in a thread, as it is announced.
pub(crate) fn activity_of(agent: &AgentId, thread: &ThreadId, kind: ActivityKind) -> DeltaPayload {
    DeltaPayload::AgentActivity(AgentActivity {
        agent_id: agent.to_string(),
        thread_id: thread.to_string(),
        kind,
        text: None,
    })
}

/// `POST /v1/threads/{id}/compact`: 202. What the agent was told so far, all but the last of it, is
/// turned into a summary, with the agent's own model. Asked again with nothing new said, it is the
/// same summary, unless that one failed. How it goes is announced in the thread.
pub(crate) async fn compact(
    State(app): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
    Json(body): Json<StartRunRequest>,
) -> Result<StatusCode, Refusal> {
    require_owner(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let thread_id = ThreadId::new(id);
    writable(&app, &ctx, &thread_id).await?;
    let agent = AgentId::new(body.agent_id);
    agent_in_thread(&app, &ctx, &thread_id, &agent).await?;
    let last = app
        .db
        .last_seq(&ctx, &thread_id)
        .await
        .map_err(|e| failure(&e))?;
    let payload =
        json!({ "threadId": thread_id.as_str(), "agentId": agent.as_str(), "asked": true });
    let mut key = format!("compact:{thread_id}:{last}:asked");
    let queued = loop {
        let job = NewJob::new(THREAD_COMPACT_KIND, payload.clone()).idempotent(key);
        let queued = app
            .db
            .enqueue_job(&ctx, job)
            .await
            .map_err(|e| failure(&e))?;
        if queued.created || queued.job.state != JobState::Dead {
            break queued;
        }
        key = format!("compact:{thread_id}:{last}:asked:{}", queued.job.id);
    };
    // The job says how it goes. One that is over says no more.
    if !queued.created && queued.job.state == JobState::Done {
        let nothing = activity_of(&agent, &thread_id, ActivityKind::NothingToSummarize);
        announce(&app, &ctx, nothing).await;
    }
    Ok(StatusCode::ACCEPTED)
}

/// Says that a run was made and puts it on the queue, in that order: what its worker says of it
/// comes after. A queued run is put there whoever made it, since whoever did may have gone before
/// they could, and a run nobody takes keeps its thread from ever having another. The job is one
/// per run.
async fn set_going(
    app: &AppState,
    ctx: &TenantCtx,
    run: &Run,
    created: bool,
) -> Result<(), StoreError> {
    if created {
        announce_run(app, ctx, run).await;
    }
    if run.state == RunState::Queued {
        let job =
            NewJob::new(RUN_KIND, json!({ "runId": run.id })).idempotent(format!("run:{}", run.id));
        app.db.enqueue_job(ctx, job).await?;
    }
    Ok(())
}

/// The run that answers the caller's message `seq`: the one it was given before, the one at work
/// in the thread, or a new one.
pub(crate) async fn answer(
    app: &AppState,
    ctx: &TenantCtx,
    thread: &ThreadId,
    agent: &AgentId,
    seq: i64,
) -> Result<Run, StoreError> {
    let (run, created) = app.db.answer_message(ctx, thread, agent, seq).await?;
    set_going(app, ctx, &run, created).await?;
    Ok(run)
}

/// `GET /v1/threads/{id}/runs`: the newest runs.
pub(crate) async fn list(
    State(app): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
) -> Result<Json<RunsPage>, Refusal> {
    require_owner(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let thread = ThreadId::new(id);
    app.db
        .can_use_thread(&ctx, &thread)
        .await
        .map_err(|e| failure(&e))?
        .ok_or_else(|| not_found("thread"))?;
    let runs = app
        .db
        .list_runs(&ctx, &thread, LIST_LIMIT)
        .await
        .map_err(|e| failure(&e))?;
    Ok(Json(RunsPage {
        items: runs.iter().map(run_view).collect(),
    }))
}

/// `GET /v1/runs`: the newest run of each agent in each thread the caller sees, where it is still
/// going or failed.
pub(crate) async fn current(
    State(app): State<AppState>,
    principal: Principal,
) -> Result<Json<RunsPage>, Refusal> {
    require_owner(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let runs = app.db.current_runs(&ctx).await.map_err(|e| failure(&e))?;
    Ok(Json(RunsPage {
        items: runs.iter().map(run_view).collect(),
    }))
}

/// `POST /v1/threads/{id}/runs/{run_id}/stop`: asks the run to stop; a queued run stops at once.
pub(crate) async fn stop(
    State(app): State<AppState>,
    principal: Principal,
    Path((id, run_id)): Path<(String, String)>,
) -> Result<Json<RunView>, Refusal> {
    require_owner(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let thread = ThreadId::new(id);
    writable(&app, &ctx, &thread).await?;
    let run = app
        .db
        .request_run_stop(&ctx, &thread, &run_id)
        .await
        .map_err(|e| failure(&e))?
        .ok_or_else(|| not_found("run"))?;
    announce_run(&app, &ctx, &run).await;
    if run.state.is_terminal() {
        // A subagent stopped before a worker held it: its parent is told here.
        report_back(&app.db, app.events.as_ref(), &ctx, &run).await;
    }
    Ok(Json(run_view(&run)))
}

/// The runs' routes.
pub(crate) fn routes() -> Router<AppState> {
    Router::new()
        .route("/v1/runs", routing::get(current))
        .route("/v1/threads/{id}/runs", routing::get(list).post(start))
        .route("/v1/threads/{id}/compact", routing::post(compact))
        .route("/v1/threads/{id}/runs/{run_id}/stop", routing::post(stop))
        .layer(DefaultBodyLimit::max(MAX_SMALL_BODY))
}
