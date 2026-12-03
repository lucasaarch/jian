//! The panel's side of this computer as a machine: the Tauri commands, the `machine_changed`
//! event, and what the machine is given from the app.

use std::any::Any;
use std::sync::Arc;

use jian_remote::transport::{Transport, WsTransport};
use jian_remote::worker::Timings;
use serde::Deserialize;
use tauri::{AppHandle, Emitter as _, Manager as _, State};

use crate::computer;
use crate::machine::{ENTRY, Machine, MachineToken, Setup, Standing};
use crate::session::Store;

const CHANGED: &str = "machine_changed";

/// The machine of this app, on the keychain entry beside the panel's session, offering `browser`
/// to the gateway's agents.
pub fn machine(app: &AppHandle, browser: Arc<dyn jian_browser::Browser>) -> tauri::Result<Machine> {
    let emitter = app.clone();
    let setup = Setup {
        folder: app.path().app_data_dir()?,
        version: app.package_info().version.to_string(),
        helper: computer::helper(),
        browser: Some(browser),
        timings: Timings::default(),
        connect: Box::new(|gateway_url, token| {
            jian_remote::tls::install_provider();
            WsTransport::new(gateway_url, token)
                .map(|transport| Box::new(transport) as Box<dyn Transport>)
                .map_err(|error| error.to_string())
        }),
        lock: Arc::new(keep_awake),
        screen: Box::new(computer::watch_screen(app.clone())),
        changed: Box::new(move |standing| {
            if let Err(error) = emitter.emit(CHANGED, standing) {
                tracing::warn!(%error, "the panel was not told this computer's machine changed");
            }
        }),
    };
    Ok(Machine::new(Store::named(ENTRY), setup))
}

/// Idle sleep only, as an agent's task needs: the display may still go dark.
fn keep_awake() -> Option<Box<dyn Any>> {
    keepawake::Builder::default()
        .idle(true)
        .reason("An agent is using this computer")
        .app_name("Jian")
        .app_reverse_domain("app.usejian.desktop")
        .create()
        .inspect_err(|error| tracing::warn!(%error, "the computer may sleep during a task"))
        .ok()
        .map(|held| Box::new(held) as Box<dyn Any>)
}

/// The panel has a session on `gateway_url`.
#[tauri::command]
pub async fn machine_start(
    machine: State<'_, Machine>,
    gateway_url: String,
) -> Result<Standing, ()> {
    Ok(machine.start(&gateway_url))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Issued {
    gateway_url: String,
    machine_id: String,
    token: String,
}

/// The machine the panel issued for this computer.
#[tauri::command]
pub async fn machine_set(machine: State<'_, Machine>, issued: Issued) -> Result<Standing, ()> {
    Ok(machine.set(&MachineToken {
        gateway_url: issued.gateway_url,
        machine_id: issued.machine_id,
        token: issued.token,
    }))
}

/// The person signs out: the machine the panel is to revoke, if this computer was one.
#[tauri::command]
pub async fn machine_sign_out(machine: State<'_, Machine>) -> Result<Option<String>, ()> {
    Ok(machine.sign_out())
}
