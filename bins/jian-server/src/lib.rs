#![allow(clippy::print_stdout)]

//! The gateway runtime shared by the `jian-server` command and the Tauri desktop host.

pub mod browser_flags;
#[cfg(feature = "channels")]
pub mod channels;
pub mod debug_jobs;
pub mod desktop;
pub mod log;
pub mod owner_token;
pub mod plugins;
