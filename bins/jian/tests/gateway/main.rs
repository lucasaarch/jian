//! The gateway end to end with the plugins this binary builds: adding and signing in to MCP
//! servers, and an MCP server that borrows another account's token. The gateway harness is the
//! server's own (`jian_server::testing`).

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
#![allow(
    clippy::assert_is_empty,
    reason = "a bare is_empty() assert reads better than assert_eq! against a typed empty array"
)]

use jian_server::testing as support;

#[cfg(not(feature = "cloud"))]
mod mcp_borrow;
mod mcp_servers;
mod plugins;
