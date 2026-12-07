//! Plugins for tests of the plugin machinery: one tool that only reads, one that writes, one
//! that needs the account's secret, and a second plugin that exists only where the gateway may
//! run a local process. They connect to no service and no binary links this crate.
//!
//! # The edition proof
//!
//! `LocalEcho` stands for a plugin that may only exist where the operator owns the machine (an
//! MCP server run as a local process). It sits behind the `local-process` capability, so a build
//! without it (the Cloud) does not compile it. The module `cloud_build` holds the proof, which
//! `cargo test --doc -p jian-plugin-echo --no-default-features` runs.

/// A build without `local-process` has no `LocalEcho`: this import does not resolve, so the block
/// below, which must fail to compile, passes. With the capability this module is not there.
///
/// ```compile_fail,E0432
/// use jian_plugin_echo::LocalEcho;
/// ```
#[cfg(not(feature = "local-process"))]
pub mod cloud_build {}

use std::sync::Arc;

use futures_util::future::BoxFuture;
use jian_plugin_api::{
    AccountContext, AccountRef, AgentEvent, ConnectContext, ConnectFinish, ConnectStart, HostError,
    NewAccount, PendingConnect, Permission, Plugin, PluginError, Started, ToolDef, ToolError,
};
use serde_json::{Value, json};

#[cfg(feature = "local-process")]
mod local;
#[cfg(feature = "local-process")]
pub use local::LocalEcho;

/// The id of [`Echo`].
pub const ECHO_ID: &str = "echo";

/// Every plugin this build of the crate has: [`Echo`], and `LocalEcho` with `local-process`.
#[must_use]
pub fn plugins() -> Vec<Arc<dyn Plugin>> {
    #[allow(unused_mut, reason = "a build without local-process adds nothing")]
    let mut all: Vec<Arc<dyn Plugin>> = vec![Arc::new(Echo)];
    #[cfg(feature = "local-process")]
    all.push(Arc::new(LocalEcho));
    all
}

/// A plugin of both editions with three tools: `say` and `check_secret` only read, `note`
/// writes.
pub struct Echo;

impl Plugin for Echo {
    fn id(&self) -> &'static str {
        ECHO_ID
    }

    fn name(&self) -> &'static str {
        "Echo"
    }

    fn kinds(&self) -> &'static [&'static str] {
        &["token"]
    }

    fn permissions(&self) -> &'static [Permission] {
        &[Permission::Secret, Permission::Events, Permission::Accounts]
    }

    fn tools(&self, _account: &AccountRef) -> Vec<ToolDef> {
        let text = json!({
            "type": "object",
            "properties": { "text": { "type": "string" } },
            "required": ["text"]
        });
        vec![
            ToolDef {
                name: "say",
                description: "Says the text back, with the account's name.".to_owned(),
                input_schema: text.clone(),
                read_only: true,
                machine: false,
                keywords: &[],
            },
            ToolDef {
                name: "check_secret",
                description: "Says whether the account has a secret and how long it is.".to_owned(),
                input_schema: json!({ "type": "object", "properties": {} }),
                read_only: true,
                machine: false,
                keywords: &[],
            },
            ToolDef {
                name: "note",
                description: "Writes a note into the account (it changes something).".to_owned(),
                input_schema: text,
                read_only: false,
                machine: false,
                keywords: &[],
            },
        ]
    }

    fn call<'a>(
        &'a self,
        ctx: &'a AccountContext<'a>,
        tool: &'a str,
        input: &'a Value,
    ) -> BoxFuture<'a, Result<String, ToolError>> {
        Box::pin(async move {
            let text = input
                .get("text")
                .and_then(Value::as_str)
                .unwrap_or_default();
            match tool {
                "say" => Ok(format!("{}: {text}", ctx.account().name)),
                "check_secret" => {
                    let secret = ctx.secret().await?;
                    Ok(format!("a secret of {} characters", secret.expose().len()))
                }
                "note" => {
                    ctx.emit(AgentEvent {
                        kind: "noted".to_owned(),
                        payload: json!({ "text": text }),
                        key: None,
                        item: None,
                        agent: None,
                    })
                    .await?;
                    Ok(format!("noted on {}", ctx.account().name))
                }
                other => Err(ToolError::new(format!("no tool named `{other}`"))),
            }
        })
    }

    fn connect_start<'a>(
        &'a self,
        ctx: &'a ConnectContext<'a>,
        request: ConnectStart,
    ) -> BoxFuture<'a, Result<Started, PluginError>> {
        Box::pin(async move {
            // As a service would: back to `return_to` with the state it was given. The
            // reference is URL-safe as it is.
            let join = if request.return_to.contains('?') {
                '&'
            } else {
                '?'
            };
            let open_url = format!(
                "{}{join}state={}&handle=echo",
                request.return_to, request.account_ref
            );
            ctx.remember(PendingConnect {
                account_ref: request.account_ref,
                verifier: None,
                return_to: request.return_to,
                data: json!({ "name": request.name }),
            })
            .await?;
            Ok(Started { open_url })
        })
    }

    fn connect_finish<'a>(
        &'a self,
        ctx: &'a ConnectContext<'a>,
        request: ConnectFinish,
    ) -> BoxFuture<'a, Result<AccountRef, PluginError>> {
        Box::pin(async move {
            let pending = ctx.recall(&request.account_ref).await?.ok_or_else(|| {
                HostError::Refused("no pending connect for this reference".to_owned())
            })?;
            let name = pending
                .data
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned();
            ctx.create_account(NewAccount {
                name,
                kind: "token".to_owned(),
                config: json!({}),
                secret: None,
            })
            .await
        })
    }
}
