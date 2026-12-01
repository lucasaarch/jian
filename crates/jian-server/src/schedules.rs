//! An agent's schedules and inbox: `/v1/agents/{id}/schedules*` and `/v1/agents/{id}/inbox`.
//!
//! A schedule is an instruction the agent carries out, with every tool it has, for whoever made it.
//! Who manages the agent has all of them, and its inbox. Anyone else who sees it makes their own,
//! which they alone of them change, and reads those made in a thread they see; any other is a 404,
//! the same as one that never existed. One who does not see the agent gets a 404 for every path. A
//! schedule that has an unsupported time (a past one-shot, a cron more often than every 5
//! minutes, an unknown zone) is a 400. Firing is `schedule_job.rs`, not a route.

use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use jian_protocol::schedules::{
    CreateScheduleRequest, InboxEventView, InboxPage, ScheduleView, SchedulesPage,
    UpdateScheduleRequest,
};
use jian_store::{
    AgentId, InboxEvent, NewSchedule, Schedule, ScheduleId, SchedulePatch, TenantCtx, Viewer, When,
};
use serde::Deserialize;

use crate::AppState;
use crate::auth::Principal;
use crate::http::{Refusal, forbidden, not_found, refuse, tenant_ctx};
use crate::memories::seen_thread;
use crate::skills::seen_agent;
use crate::workspace::{DEFAULT_PAGE, cursor, failure, now_ms, viewer};

#[derive(Deserialize)]
pub(crate) struct ListQuery {
    cursor: Option<String>,
    limit: Option<u32>,
}

fn view(schedule: Schedule) -> ScheduleView {
    ScheduleView {
        id: schedule.id.to_string(),
        name: schedule.name,
        instruction: schedule.instruction,
        at: schedule.run_at,
        cron: schedule.cron,
        time_zone: schedule.time_zone,
        enabled: schedule.enabled,
        next_run_at: schedule.next_run_at,
        last_run_at: schedule.last_run_at,
        last_error: schedule.last_error,
        thread: schedule.thread_id.map(|t| t.to_string()),
        created_at: schedule.created_at,
    }
}

fn event_view(event: InboxEvent) -> InboxEventView {
    InboxEventView {
        id: event.id,
        kind: event.kind,
        payload: event.payload,
        schedule_id: event.schedule_id.map(|s| s.to_string()),
        due_at: event.due_at,
        created_at: event.created_at,
        consumed_at: event.consumed_at,
    }
}

fn invalid(why: &str) -> Refusal {
    refuse(StatusCode::BAD_REQUEST, "invalid_input", why)
}

/// Whether someone who does not manage the agent may read the schedule.
async fn reads(
    app: &AppState,
    ctx: &TenantCtx,
    viewer: &Viewer,
    schedule: &Schedule,
) -> Result<bool, Refusal> {
    if schedule.created_by == viewer.account {
        return Ok(true);
    }
    let Some(thread) = &schedule.thread_id else {
        return Ok(false);
    };
    let thread = app.db.thread(ctx, viewer, thread).await;
    Ok(thread.map_err(|e| failure(&e))?.is_some())
}

/// One schedule of an agent the caller sees, if they may read it, and whether it is theirs to change.
async fn read_one(
    app: &AppState,
    ctx: &TenantCtx,
    viewer: &Viewer,
    agent: String,
    schedule: String,
) -> Result<(AgentId, Schedule, bool), Refusal> {
    let (agent, manages) = seen_agent(app, ctx, viewer, agent).await?;
    let found = app
        .db
        .schedule(ctx, &agent, &ScheduleId::new(schedule))
        .await
        .map_err(|e| failure(&e))?
        .ok_or_else(|| not_found("schedule"))?;
    if !manages && !reads(app, ctx, viewer, &found).await? {
        return Err(not_found("schedule"));
    }
    let changes = manages || found.created_by == viewer.account;
    Ok((agent, found, changes))
}

/// The same, for who changes it.
async fn changed_one(
    app: &AppState,
    ctx: &TenantCtx,
    viewer: &Viewer,
    agent: String,
    schedule: String,
) -> Result<(AgentId, ScheduleId), Refusal> {
    let (agent, found, changes) = read_one(app, ctx, viewer, agent, schedule).await?;
    if !changes {
        return Err(forbidden(
            "only who made a schedule, or who manages the agent, may change it",
        ));
    }
    Ok((agent, found.id))
}

/// `GET /v1/agents/{id}/schedules`.
pub(crate) async fn list(
    State(app): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
    Query(query): Query<ListQuery>,
) -> Result<Json<SchedulesPage>, Refusal> {
    let viewer = viewer(&principal)?;
    let after = cursor(query.cursor.as_deref())?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let (agent, manages) = seen_agent(&app, &ctx, &viewer, id).await?;
    let page = app
        .db
        .list_schedules(&ctx, &agent, after, query.limit.unwrap_or(DEFAULT_PAGE))
        .await
        .map_err(|e| failure(&e))?;
    let mut items = Vec::new();
    // shortcut: a page may come short and each one asks for its thread; an agent has at most
    // MAX_SCHEDULES_PER_AGENT, and more than that would want it in the query.
    for schedule in page.items {
        if manages || reads(&app, &ctx, &viewer, &schedule).await? {
            items.push(view(schedule));
        }
    }
    Ok(Json(SchedulesPage {
        next_cursor: page.next.map(|n| n.to_string()),
        items,
    }))
}

/// The time that was given, if one was.
fn when(at: Option<String>, cron: Option<String>) -> Result<Option<When>, Refusal> {
    match (at, cron) {
        (Some(at), None) => jian_core::parse_instant_ms(&at)
            .map(|at| Some(When::Once(at)))
            .ok_or_else(|| invalid("`at` is not an ISO 8601 time with an offset")),
        (None, Some(cron)) => Ok(Some(When::Cron(cron))),
        (None, None) => Ok(None),
        _ => Err(invalid("give one of `at` and `cron`, and not both")),
    }
}

/// `POST /v1/agents/{id}/schedules`.
pub(crate) async fn create(
    State(app): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
    Json(body): Json<CreateScheduleRequest>,
) -> Result<(StatusCode, Json<ScheduleView>), Refusal> {
    let viewer = viewer(&principal)?;
    let when =
        when(body.at, body.cron)?.ok_or_else(|| invalid("give exactly one of `at` and `cron`"))?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let (agent, _) = seen_agent(&app, &ctx, &viewer, id).await?;
    let thread = match body.thread {
        Some(thread) => Some(seen_thread(&app, &ctx, &viewer, thread).await?),
        None => None,
    };
    app.db
        .check_disk_quota(&ctx)
        .await
        .map_err(|e| failure(&e))?;
    let schedule = app
        .db
        .create_schedule(
            &ctx,
            &viewer.account,
            &agent,
            &NewSchedule {
                name: body.name,
                instruction: body.instruction,
                when,
                time_zone: body.time_zone,
                thread,
            },
            now_ms(),
        )
        .await
        .map_err(|e| failure(&e))?;
    Ok((StatusCode::CREATED, Json(view(schedule))))
}

/// `GET /v1/agents/{id}/schedules/{scheduleId}`.
pub(crate) async fn get(
    State(app): State<AppState>,
    principal: Principal,
    Path((id, schedule)): Path<(String, String)>,
) -> Result<Json<ScheduleView>, Refusal> {
    let viewer = viewer(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let (_, found, _) = read_one(&app, &ctx, &viewer, id, schedule).await?;
    Ok(Json(view(found)))
}

/// `PATCH /v1/agents/{id}/schedules/{scheduleId}`.
pub(crate) async fn update(
    State(app): State<AppState>,
    principal: Principal,
    Path((id, schedule)): Path<(String, String)>,
    Json(body): Json<UpdateScheduleRequest>,
) -> Result<Json<ScheduleView>, Refusal> {
    let viewer = viewer(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let (agent, schedule) = changed_one(&app, &ctx, &viewer, id, schedule).await?;
    app.db
        .update_schedule(
            &ctx,
            &agent,
            &schedule,
            &SchedulePatch {
                name: body.name,
                instruction: body.instruction,
                when: when(body.at, body.cron)?,
                time_zone: body.time_zone,
                enabled: body.enabled,
            },
            now_ms(),
        )
        .await
        .map_err(|e| failure(&e))?
        .map(|s| Json(view(s)))
        .ok_or_else(|| not_found("schedule"))
}

/// `DELETE /v1/agents/{id}/schedules/{scheduleId}`.
pub(crate) async fn delete(
    State(app): State<AppState>,
    principal: Principal,
    Path((id, schedule)): Path<(String, String)>,
) -> Result<StatusCode, Refusal> {
    let viewer = viewer(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let (agent, schedule) = changed_one(&app, &ctx, &viewer, id, schedule).await?;
    let gone = app
        .db
        .delete_schedule(&ctx, &agent, &schedule)
        .await
        .map_err(|e| failure(&e))?;
    if gone {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(not_found("schedule"))
    }
}

/// `GET /v1/agents/{id}/inbox`: read-only here; the runtime takes what is in it.
pub(crate) async fn inbox(
    State(app): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
    Query(query): Query<ListQuery>,
) -> Result<Json<InboxPage>, Refusal> {
    let viewer = viewer(&principal)?;
    let after = cursor(query.cursor.as_deref())?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let (agent, manages) = seen_agent(&app, &ctx, &viewer, id).await?;
    if !manages {
        return Err(forbidden(
            "only the agent's creator or an admin may read its inbox",
        ));
    }
    let page = app
        .db
        .inbox(&ctx, &agent, after, query.limit.unwrap_or(DEFAULT_PAGE))
        .await
        .map_err(|e| failure(&e))?;
    Ok(Json(InboxPage {
        next_cursor: page.next.map(|n| n.to_string()),
        items: page.items.into_iter().map(event_view).collect(),
    }))
}
