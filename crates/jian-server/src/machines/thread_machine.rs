//! Where an agent works in a conversation: `PUT /v1/threads/{id}/agents/{agent_id}/machine`.
//!
//! Only in the owner's conversation with that agent alone: on that machine the agent then does
//! what the conversation asks of it.

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use jian_exec::GATEWAY;
use jian_protocol::threads::SetThreadMachineRequest;
use jian_store::{AgentId, MachineId, ThreadId, ThreadMachine};

use crate::AppState;
use crate::http::auth::Principal;
use crate::http::records::failure;
use crate::http::{Refusal, forbidden, refuse, require_owner, tenant_ctx};
use crate::runs::{agent_in_thread, writable};

/// 204 once it is told. It holds from the agent's next turn.
pub(crate) async fn put(
    State(app): State<AppState>,
    principal: Principal,
    Path((id, agent)): Path<(String, String)>,
    Json(body): Json<SetThreadMachineRequest>,
) -> Result<StatusCode, Refusal> {
    require_owner(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let (thread, agent) = (ThreadId::new(id), AgentId::new(agent));
    writable(&app, &ctx, &thread).await?;
    agent_in_thread(&app, &ctx, &thread, &agent).await?;
    if !app
        .db
        .alone_with_owner(&ctx, &thread, &agent)
        .await
        .map_err(|e| failure(&e))?
    {
        return Err(forbidden(
            "where an agent works is said in a conversation with that agent alone",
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
        // The store reads the tenant's own machines only, so another one's id is the same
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
