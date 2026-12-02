//! Where a run's shell and file tools execute: where its conversation works.
//!
//! [`AgentMachines`] is the gateway's [`Executor`]. When a run first needs a machine it reads where
//! the conversation was told to work and opens either the gateway's own machine (when the deploy
//! allows it) or a connected one through the [`MachineHub`]. A run may move: what it opens after is
//! the other machine, and so is what the conversation's next runs open.
//!
//! A hub machine is keyed by tenant and id, and the tenant comes from the run's scope, never
//! from the agent's config, so a config that names another tenant's machine reaches nothing.

mod hub_machine;

use hub_machine::HubMachine;

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use futures_util::future::BoxFuture;
use jian_exec::{ExecError, Executor, GATEWAY, LocalExecutor, Place, PlaceKind, Scope};
use jian_store::{
    AgentId, Database, Machine, MachineId, TenantCtx, TenantId, ThreadId, ThreadMachine,
};
use tokio::sync::OnceCell;

use crate::{MachineHub, Settings};

/// The most machines of a tenant a run is shown.
const MAX_PLACES: u32 = 50;
/// How long a file operation may take on a machine.
const FILES_TIMEOUT: Duration = Duration::from_secs(30);

/// Opens the machine each agent chose, or none.
pub struct AgentMachines {
    db: Arc<Database>,
    hub: MachineHub,
    /// The gateway's own machine; `None` where the deploy does not allow it.
    local: Option<LocalExecutor>,
    /// The gateway runs on the person's own computer.
    in_front: bool,
}

impl AgentMachines {
    /// Machines of `hub` for the tenants in `db`, and `local` for agents that chose the
    /// gateway's own, which is `None` where the deploy forbids it.
    #[must_use]
    pub fn new(db: Arc<Database>, hub: MachineHub, local: Option<LocalExecutor>) -> Self {
        Self {
            db,
            hub,
            local,
            in_front: false,
        }
    }

    /// The executor a deploy's settings call for: agents may run on this machine, in folders
    /// under `work_dir`, only when [`Settings::gateway_machine`] is on.
    #[must_use]
    pub fn from_settings(
        db: Arc<Database>,
        hub: MachineHub,
        settings: &Settings,
        work_dir: &Path,
    ) -> Self {
        let local = settings
            .gateway_machine()
            .then(|| LocalExecutor::new(work_dir));
        Self {
            in_front: cfg!(feature = "local"),
            ..Self::new(db, hub, local)
        }
    }

    async fn ctx(&self, scope: &Scope) -> Result<TenantCtx, ExecError> {
        let unavailable = || ExecError::Unavailable("cannot read the workspace".to_owned());
        let tenant = TenantId::parse(&scope.tenant).map_err(|_| unavailable())?;
        self.db.tenant(tenant).await.map_err(|_| unavailable())
    }

    /// The connected machines of the run's tenant, and whether each is on.
    async fn connected(&self, ctx: &TenantCtx) -> Result<Vec<(Machine, bool)>, ExecError> {
        let page = self
            .db
            .list_machines(ctx, None, MAX_PLACES)
            .await
            .map_err(|_| ExecError::Unavailable("cannot read the machines".to_owned()))?;
        let machines = page.items.into_iter().filter(|machine| !machine.revoked);
        Ok(machines
            .map(|machine| {
                let on = self
                    .hub
                    .is_online(ctx.id(), &MachineId::new(machine.id.clone()));
                (machine, on)
            })
            .collect())
    }

    /// Where the run works: where its conversation was told to, or the gateway's own machine, or,
    /// where there is none, the only machine that is connected.
    async fn choose(&self, scope: &Scope) -> Result<Option<ThreadMachine>, ExecError> {
        let ctx = self.ctx(scope).await?;
        let (thread, agent) = (
            ThreadId::new(scope.thread.clone()),
            AgentId::new(scope.agent.clone()),
        );
        let told = self
            .db
            .thread_machine(&ctx, &thread, &agent)
            .await
            .map_err(|_| ExecError::Unavailable("cannot read where to work".to_owned()))?;
        if told.is_some() || self.local.is_some() {
            return Ok(Some(told.unwrap_or(ThreadMachine::Gateway)));
        }
        // A conversation the tenant does not have works nowhere in it.
        if !matches!(self.db.thread_kind(&ctx, &thread).await, Ok(Some(_))) {
            return Ok(None);
        }
        let mut on = self.connected(&ctx).await?;
        on.retain(|(_, on)| *on);
        Ok(match on.as_slice() {
            [(machine, _)] => Some(ThreadMachine::Machine(MachineId::new(machine.id.clone()))),
            _ => None,
        })
    }

    async fn hub_machine(&self, scope: &Scope, id: MachineId) -> Result<HubMachine, ExecError> {
        let ctx = self.ctx(scope).await?;
        let tenant = ctx.id().clone();
        let known = self
            .db
            .machine(&ctx, &id)
            .await
            .map_err(|_| ExecError::Unavailable("cannot read the machine".to_owned()))?;
        let Some(known) = known else {
            return Err(ExecError::Unavailable(
                "the machine chosen for this conversation no longer exists; choose another"
                    .to_owned(),
            ));
        };
        if !self.hub.is_online(&tenant, &id) {
            return Err(ExecError::Unavailable(format!(
                "the machine {} is offline",
                known.name
            )));
        }
        Ok(HubMachine {
            hub: self.hub.clone(),
            tenant,
            machine: id,
            home: OnceCell::new(),
        })
    }
}

impl Executor for AgentMachines {
    fn several<'a>(&'a self, scope: &'a Scope) -> BoxFuture<'a, bool> {
        Box::pin(async move {
            let own = usize::from(self.local.is_some());
            match self.ctx(scope).await {
                Ok(ctx) => self
                    .connected(&ctx)
                    .await
                    .is_ok_and(|connected| own + connected.len() > 1),
                Err(_) => false,
            }
        })
    }

    fn places<'a>(&'a self, scope: &'a Scope) -> BoxFuture<'a, Vec<Place>> {
        Box::pin(async move {
            let Ok(ctx) = self.ctx(scope).await else {
                return Vec::new();
            };
            let current = self.choose(scope).await.ok().flatten();
            let gateway = self.local.as_ref().map(|_| Place {
                id: GATEWAY.to_owned(),
                name: if self.in_front {
                    "This computer"
                } else {
                    "The gateway"
                }
                .to_owned(),
                kind: if self.in_front {
                    PlaceKind::Computer
                } else {
                    PlaceKind::Cloud
                },
                os: Some(std::env::consts::OS.to_owned()),
                current: current == Some(ThreadMachine::Gateway),
            });
            let connected = self.connected(&ctx).await.unwrap_or_default();
            let connected = connected.into_iter().filter(|(_, on)| *on);
            gateway
                .into_iter()
                .chain(connected.map(|(machine, _)| {
                    let id = MachineId::new(machine.id.clone());
                    Place {
                        id: machine.id,
                        name: machine.name,
                        kind: PlaceKind::Connected,
                        os: machine.os,
                        current: current == Some(ThreadMachine::Machine(id)),
                    }
                }))
                .collect()
        })
    }

    fn use_place<'a>(
        &'a self,
        scope: &'a Scope,
        id: &'a str,
    ) -> BoxFuture<'a, Result<(), ExecError>> {
        Box::pin(async move {
            let ctx = self.ctx(scope).await?;
            let machine = if id == GATEWAY && self.local.is_some() {
                ThreadMachine::Gateway
            } else {
                let id = MachineId::new(id.to_owned());
                self.hub_machine(scope, id.clone()).await?;
                ThreadMachine::Machine(id)
            };
            let (thread, agent) = (
                ThreadId::new(scope.thread.clone()),
                AgentId::new(scope.agent.clone()),
            );
            self.db
                .set_thread_machine(&ctx, &thread, &agent, &machine)
                .await
                .map_err(|_| ExecError::Unavailable("cannot keep where to work".to_owned()))
        })
    }

    fn open<'a>(
        &'a self,
        scope: &'a Scope,
    ) -> BoxFuture<'a, Result<Box<dyn jian_exec::Machine>, ExecError>> {
        Box::pin(async move {
            match self.choose(scope).await? {
                None => Err(ExecError::Unavailable(
                    "there is no machine to run on, or more than one and none was chosen"
                        .to_owned(),
                )),
                Some(ThreadMachine::Gateway) => match &self.local {
                    Some(local) => local.open(scope).await,
                    None => Err(ExecError::Unavailable(
                        "this deployment does not run agents on the gateway's own machine"
                            .to_owned(),
                    )),
                },
                Some(ThreadMachine::Machine(id)) => {
                    let machine: Box<dyn jian_exec::Machine> =
                        Box::new(self.hub_machine(scope, id).await?);
                    Ok(machine)
                }
            }
        })
    }
}
