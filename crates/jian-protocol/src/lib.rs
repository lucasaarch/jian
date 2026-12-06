//! The wire protocol between the gateway and a connected machine: the JSON messages of the
//! worker's WebSocket and the limits both sides keep.
//!
//! It is only types and the pure functions that frame them. It does no IO, holds no state and
//! knows nothing about how either side runs a task; `jian-remote` speaks it from the machine, and
//! the server will speak it from the gateway. Every type here is serialized as the TypeScript
//! gateway already expects, so a change that a peer of the other version would misread bumps
//! [`machine::PROTOCOL_VERSION`]. [`auth`] holds `GET /v1/me` and the error body of the plain HTTP routes, which have no
//! version of their own: they are additive.

pub mod agents;
pub mod artifacts;
pub mod auth;
pub mod channels;
pub mod client;
pub mod connectors;
pub mod health;
pub mod items;
pub mod llm;
pub mod machine;
pub mod marketplaces;
pub mod memories;
pub mod objectives;
pub mod people;
pub mod plugins;
pub mod projects;
pub mod relay;
pub mod runs;
pub mod schedules;
pub mod skills;
pub mod threads;

pub use llm::{providers, quotas};
pub use runs::{subagents, wake};
