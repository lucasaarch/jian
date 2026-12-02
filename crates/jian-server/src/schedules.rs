//! An agent's schedules and inbox: `/v1/agents/{id}/schedules*` and `/v1/agents/{id}/inbox`.
//!
//! A schedule is an instruction the agent carries out, with every tool it has, for whoever made it.
//! Whoever is signed in to the home sees and changes every schedule and inbox of its agents; one
//! that does not exist is a 404. A schedule that has an unsupported time (a past one-shot, a cron
//! more often than every 5 minutes, an unknown zone) is a 400. Firing is `schedule_job.rs`, not a
//! route.

pub(crate) mod job;
pub(crate) mod run_job;

use axum::extract::DefaultBodyLimit;
use axum::{Router, routing};

use crate::agents::MAX_AGENT_BODY;
use crate::http::MAX_SMALL_BODY;

use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use jian_protocol::schedules::{
    CreateScheduleRequest, InboxEventView, InboxPage, ScheduleView, SchedulesPage,
    UpdateScheduleRequest,
};
use jian_store::{
    AgentId, InboxEvent, NewSchedule, Schedule, ScheduleId, SchedulePatch, TenantCtx, When,
};
use serde::Deserialize;

use crate::AppState;
use crate::http::auth::Principal;
use crate::http::shared::{DEFAULT_PAGE, cursor, failure, now_ms, seen_agent, seen_thread};
use crate::http::{Refusal, not_found, refuse, require_owner, tenant_ctx};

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

/// One schedule of the agent `agent`.
async fn schedule_of(
    app: &AppState,
    ctx: &TenantCtx,
    agent: String,
    schedule: String,
) -> Result<(AgentId, Schedule), Refusal> {
    let agent = seen_agent(app, ctx, agent).await?;
    let found = app
        .db
        .schedule(ctx, &agent, &ScheduleId::new(schedule))
        .await
        .map_err(|e| failure(&e))?
        .ok_or_else(|| not_found("schedule"))?;
    Ok((agent, found))
}

/// `GET /v1/agents/{id}/schedules`.
pub(crate) async fn list(
    State(app): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
    Query(query): Query<ListQuery>,
) -> Result<Json<SchedulesPage>, Refusal> {
    require_owner(&principal)?;
    let after = cursor(query.cursor.as_deref())?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let agent = seen_agent(&app, &ctx, id).await?;
    let page = app
        .db
        .list_schedules(&ctx, &agent, after, query.limit.unwrap_or(DEFAULT_PAGE))
        .await
        .map_err(|e| failure(&e))?;
    Ok(Json(SchedulesPage {
        next_cursor: page.next.map(|n| n.to_string()),
        items: page.items.into_iter().map(view).collect(),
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
    require_owner(&principal)?;
    let when =
        when(body.at, body.cron)?.ok_or_else(|| invalid("give exactly one of `at` and `cron`"))?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let agent = seen_agent(&app, &ctx, id).await?;
    let thread = match body.thread {
        Some(thread) => Some(seen_thread(&app, &ctx, thread).await?),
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
    require_owner(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let (_, found) = schedule_of(&app, &ctx, id, schedule).await?;
    Ok(Json(view(found)))
}

/// `PATCH /v1/agents/{id}/schedules/{scheduleId}`.
pub(crate) async fn update(
    State(app): State<AppState>,
    principal: Principal,
    Path((id, schedule)): Path<(String, String)>,
    Json(body): Json<UpdateScheduleRequest>,
) -> Result<Json<ScheduleView>, Refusal> {
    require_owner(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let (agent, schedule) = schedule_of(&app, &ctx, id, schedule).await?;
    let schedule = schedule.id;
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
    require_owner(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let (agent, schedule) = schedule_of(&app, &ctx, id, schedule).await?;
    let schedule = schedule.id;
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
    require_owner(&principal)?;
    let after = cursor(query.cursor.as_deref())?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let agent = seen_agent(&app, &ctx, id).await?;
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

/// The schedules' routes, and the inbox of what they fired.
pub(crate) fn routes() -> Router<AppState> {
    let small = Router::new()
        .route("/v1/agents/{id}/inbox", routing::get(inbox))
        .layer(DefaultBodyLimit::max(MAX_SMALL_BODY));
    let records = Router::new()
        .route("/v1/agents/{id}/schedules", routing::get(list).post(create))
        .route(
            "/v1/agents/{id}/schedules/{scheduleId}",
            routing::get(get).patch(update).delete(delete),
        )
        .layer(DefaultBodyLimit::max(MAX_AGENT_BODY));
    small.merge(records)
}
