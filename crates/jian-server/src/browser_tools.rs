//! The agent's browser tools, and the artifact renderer the same browser gives the gateway.
//!
//! A run has the `browser_*` tools only on a gateway that has a browser program
//! (the binary decides; see `AgentRunner::with_browser`), so the model is never offered a tool
//! that cannot work. A page is of an agent in a conversation, and goes on from one run to the next: it
//! is kept under the three, so no other tenant, agent or conversation reaches its cookies, and it
//! closes with `browser_close` or when it has not been used for a while. In the desktop app the
//! person sees it too, and may have moved it. Results are text, so there is no screenshot tool: a picture
//! would have nowhere to go (the browser draws PDF and PNG for artifacts instead).

use std::sync::Arc;

use futures_util::future::BoxFuture;
use jian_browser::{Browser, Format, NetworkPolicy, Read, Sessions};
use jian_core::ArtifactKind;
use jian_llm::ToolSpec;
use jian_runtime::{BROWSER, Family, Tool, ToolEnv};
use serde_json::{Value, json};
use tokio::sync::Semaphore;

use crate::{ArtifactRenderer, RenderFormat};

/// The names of the browser tools.
pub const OPEN: &str = "browser_open";
/// Reads the page as it is.
pub const READ: &str = "browser_read";
/// Closes the page.
pub const CLOSE: &str = "browser_close";

/// The most artifact files drawn at once: a public link may ask for them as fast as it is let in.
const MAX_RENDERS: usize = 2;

/// What a page may reach on this build: in the Cloud (`multi-tenant`) only the public internet,
/// the same rule as an outbound request (`outbound`); elsewhere the owner's own network too.
#[must_use]
pub fn browser_policy() -> NetworkPolicy {
    if cfg!(feature = "multi-tenant") {
        NetworkPolicy::PublicOnly
    } else {
        NetworkPolicy::AnyNetwork
    }
}

/// The three tools, over `sessions`.
#[must_use]
pub fn browser_tools(sessions: Arc<Sessions>) -> Vec<Arc<dyn Tool>> {
    vec![
        Arc::new(Open {
            sessions: Arc::clone(&sessions),
        }),
        Arc::new(ReadPage {
            sessions: Arc::clone(&sessions),
        }),
        Arc::new(Close { sessions }),
    ]
}

/// What the desktop app knows the page by as well.
fn name(env: &ToolEnv<'_>) -> String {
    format!("{}/{}", env.agent, env.thread)
}

fn key(env: &ToolEnv<'_>) -> String {
    format!("{}/{}", env.ctx.id(), name(env))
}

fn told(read: &Read) -> String {
    format!("{}\n{}\n\n{}", read.page.url, read.page.title, read.text)
}

struct Open {
    sessions: Arc<Sessions>,
}

impl Tool for Open {
    fn name(&self) -> &'static str {
        OPEN
    }

    fn spec(&self) -> ToolSpec {
        ToolSpec {
            name: OPEN.to_owned(),
            description: format!(
                "Opens a page in this conversation's browser, scripts and cookies included; returns its \
                 final address, title and text. {}",
                if browser_policy() == NetworkPolicy::AnyNetwork {
                    "A server on this machine or its network is opened too."
                } else {
                    "Private addresses are refused."
                }
            ),
            input_schema: json!({
                "type": "object",
                "properties": { "url": { "type": "string", "description": "An http or https address." } },
                "required": ["url"]
            }),
            cache: false,
        }
    }

    fn needs_machine(&self) -> bool {
        false
    }

    fn family(&self) -> Family {
        BROWSER
    }

    fn call<'a>(
        &'a self,
        input: &'a Value,
        env: &'a ToolEnv<'a>,
    ) -> BoxFuture<'a, Result<String, String>> {
        Box::pin(async move {
            let url = input
                .get("url")
                .and_then(Value::as_str)
                .ok_or("`url` is required and must be a string")?;
            let read = self
                .sessions
                .read(&key(env), &name(env), url)
                .await
                .map_err(|e| e.to_string())?;
            Ok(told(&read))
        })
    }
}

struct ReadPage {
    sessions: Arc<Sessions>,
}

impl Tool for ReadPage {
    fn name(&self) -> &'static str {
        READ
    }

    fn spec(&self) -> ToolSpec {
        ToolSpec {
            name: READ.to_owned(),
            description:
                "Reads the page open in this conversation's browser as it is now, without \
                          loading it again; the person may have moved it or signed in."
                    .to_owned(),
            input_schema: json!({ "type": "object", "properties": {} }),
            cache: false,
        }
    }

    fn needs_machine(&self) -> bool {
        false
    }

    fn family(&self) -> Family {
        BROWSER
    }

    fn call<'a>(
        &'a self,
        _input: &'a Value,
        env: &'a ToolEnv<'a>,
    ) -> BoxFuture<'a, Result<String, String>> {
        Box::pin(async move {
            let read = self.sessions.current(&key(env), &name(env)).await;
            match read.map_err(|e| e.to_string())? {
                Some(read) => Ok(told(&read)),
                None => Ok("no page is open".to_owned()),
            }
        })
    }
}

struct Close {
    sessions: Arc<Sessions>,
}

impl Tool for Close {
    fn name(&self) -> &'static str {
        CLOSE
    }

    fn spec(&self) -> ToolSpec {
        ToolSpec {
            name: CLOSE.to_owned(),
            description: "Closes this conversation's browser page and forgets its cookies."
                .to_owned(),
            input_schema: json!({ "type": "object", "properties": {} }),
            cache: false,
        }
    }

    fn needs_machine(&self) -> bool {
        false
    }

    fn family(&self) -> Family {
        BROWSER
    }

    fn call<'a>(
        &'a self,
        _input: &'a Value,
        env: &'a ToolEnv<'a>,
    ) -> BoxFuture<'a, Result<String, String>> {
        Box::pin(async move {
            Ok(if self.sessions.close(&key(env)).await {
                "closed".to_owned()
            } else {
                "no page was open".to_owned()
            })
        })
    }
}

/// Draws artifacts as PDF and PNG with the gateway's browser.
pub struct BrowserRenderer {
    browser: Arc<dyn Browser>,
    slots: Semaphore,
}

impl BrowserRenderer {
    /// A renderer over `browser`.
    #[must_use]
    pub fn new(browser: Arc<dyn Browser>) -> Self {
        Self {
            browser,
            slots: Semaphore::new(MAX_RENDERS),
        }
    }
}

impl ArtifactRenderer for BrowserRenderer {
    fn render<'a>(
        &'a self,
        kind: ArtifactKind,
        title: &'a str,
        content: &'a str,
        format: RenderFormat,
    ) -> BoxFuture<'a, Result<Vec<u8>, String>> {
        Box::pin(async move {
            let _slot = self.slots.acquire().await.map_err(|e| e.to_string())?;
            let format = match format {
                RenderFormat::Pdf => Format::Pdf,
                RenderFormat::Png => Format::Png,
            };
            jian_browser::render(self.browser.as_ref(), kind, title, content, format)
                .await
                .map_err(|e| e.to_string())
        })
    }
}
