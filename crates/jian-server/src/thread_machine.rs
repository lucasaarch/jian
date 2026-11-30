//! Where an agent works in a conversation: `PUT /v1/threads/{id}/agents/{agent_id}/machine`.
//!
//! Only who made the agent says it, and only in a conversation with nobody else in it: on that
//! machine the agent then does what the conversation asks of it.

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use jian_exec::GATEWAY;
use jian_protocol::threads::SetThreadMachineRequest;
use jian_store::{AgentId, MachineId, ThreadId, ThreadMachine};

use crate::AppState;
use crate::auth::Principal;
use crate::http::{Refusal, forbidden, refuse, tenant_ctx};
use crate::runs::{agent_in_thread, member};
use crate::workspace::{failure, viewer};

/// 204 once it is told. It holds from the agent's next turn.
pub(crate) async fn put(
    State(app): State<AppState>,
    principal: Principal,
    Path((id, agent)): Path<(String, String)>,
    Json(body): Json<SetThreadMachineRequest>,
) -> Result<StatusCode, Refusal> {
    let viewer = viewer(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let (thread, agent) = (ThreadId::new(id), AgentId::new(agent));
    member(&app, &ctx, &viewer, &thread).await?;
    agent_in_thread(&app, &ctx, &viewer, &thread, &agent).await?;
    if !app
        .db
        .only_its_maker_is_there(&ctx, &thread, &agent)
        .await
        .map_err(|e| failure(&e))?
    {
        return Err(forbidden(
            "only who made the agent says where it works, in a conversation of their own with it",
        ));
    }
    let bad = |why: &str| refuse(StatusCode::BAD_REQUEST, "invalid_input", why);
    let machine = if body.machine == GATEWAY {
        if !app.settings.gateway_machine() {
            return Err(bad(
                "this deployment does not let agents run on the gateway's own machine",
            ));
        }
        ThreadMachine::Gateway
    } else {
        let machine = MachineId::new(body.machine);
        // The store reads the workspace's own machines only, so another one's id is the same
        // answer as an id that was never made.
        app.db
            .machine(&ctx, &machine)
            .await
            .map_err(|e| failure(&e))?
            .ok_or_else(|| bad("that machine is not in this workspace"))?;
        ThreadMachine::Machine(machine)
    };
    app.db
        .set_thread_machine(&ctx, &thread, &agent, &machine)
        .await
        .map_err(|e| failure(&e))?;
    Ok(StatusCode::NO_CONTENT)
}
