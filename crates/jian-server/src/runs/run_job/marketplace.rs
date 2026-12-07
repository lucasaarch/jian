//! Make a run's marketplace capabilities depend on the worker that will execute its tools.

use std::time::Duration;

use futures_util::{StreamExt, stream};
use jian_protocol::machine::PluginPackageTask;
use jian_runtime::MachineSlot;
use jian_store::{Database, PluginInstallId, TenantCtx};

pub(super) async fn prepare(
    db: &Database,
    ctx: &TenantCtx,
    slot: &MachineSlot,
) -> Vec<PluginInstallId> {
    let Ok(pins) = db.installed_plugin_package_pins(ctx).await else {
        return Vec::new();
    };
    if pins.is_empty() {
        return Vec::new();
    }
    let Ok(machine) = slot.get().await else {
        return Vec::new();
    };
    let mut work = stream::iter(pins)
        .map(|(id, source_commit, hash)| {
            let machine = &machine;
            async move {
                let task = PluginPackageTask {
                    install_id: id.to_string(),
                    source_commit: source_commit.clone(),
                    hash: hash.clone(),
                };
                machine
                    .prepare_plugin(task)
                    .await
                    .ok()
                    .map(|()| (id, source_commit, hash))
            }
        })
        .buffer_unordered(4);
    let mut ready = Vec::new();
    let _ = tokio::time::timeout(Duration::from_secs(30), async {
        while let Some(prepared) = work.next().await {
            ready.extend(prepared);
        }
    })
    .await;
    // An install could have changed or been removed while packages were downloading. IDs alone
    // cannot distinguish two versions of the same installation.
    let current = db
        .installed_plugin_package_pins(ctx)
        .await
        .unwrap_or_default();
    ready
        .into_iter()
        .filter(|pin| current.contains(pin))
        .map(|(id, _, _)| id)
        .collect()
}
