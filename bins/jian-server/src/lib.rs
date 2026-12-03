#![allow(clippy::print_stdout)]

//! The gateway runtime of the `jian-server` command, which its tests drive too.

pub mod browser_flags;
#[cfg(feature = "channels")]
pub mod channels;
pub mod debug_jobs;
pub mod lifecycle;
pub mod log;
pub mod owner_token;
pub mod plugins;
