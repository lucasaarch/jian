//! The agent's browser tools, and the artifact renderer the same browser gives the gateway.
//!
//! A run has the `browser_*` tools only where there is a browser for it, so the model is never
//! offered a tool that cannot work: the browser of the machine its conversation works on, when that
//! machine has one (the desktop app's, which the person sees; see
//! `AgentRunner::with_machine_browsers`), and otherwise the gateway's own program, where the binary
//! has one (`AgentRunner::with_browser`). A page is of an agent in a conversation, and goes on
//! from one run to the next: it is kept under the three, so no other tenant, agent or conversation
//! reaches its cookies, and it closes with `browser_close` or when it has not been used for a
//! while. On the person's computer they see it too, and may have moved it. Results are text, so
//! there is no screenshot tool: a picture would have nowhere to go (the browser draws PDF and PNG
//! for artifacts instead).

use std::sync::Arc;

use futures_util::future::BoxFuture;
use jian_browser::act::{Act, Look};
use jian_browser::{Browser, Format, NetworkPolicy, Read, Sessions, Who};
use jian_core::ArtifactKind;
use jian_llm::ToolSpec;
use jian_runtime::{BROWSER, Family, Tool, ToolEnv};
use serde_json::{Value, json};
use tokio::sync::Semaphore;

use crate::machines::pointer::AgentPointer;
use crate::{ArtifactRenderer, RenderFormat};

/// The names of the browser tools.
pub const OPEN: &str = "browser_open";
/// Reads the page as it is.
pub const READ: &str = "browser_read";
/// Lists what there is to press and to write in.
pub const LOOK: &str = "browser_look";
/// Presses, writes, chooses, scrolls.
pub const ACT: &str = "browser_act";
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

/// The pages a run works in, and whether they are on the machine its conversation works on rather
/// than on this gateway.
pub(crate) struct RunPages {
    pub sessions: Arc<Sessions>,
    pub on_machine: bool,
}

/// The tools, over `sessions`. A run that nobody asked for (`asked`) only reads: the pages may be
/// signed in as the person, who is not behind it. `on_machine` when the pages are on the person's
/// computer, which reaches its own network whatever this gateway's [`browser_policy`] is.
#[must_use]
pub fn browser_tools(
    sessions: &Arc<Sessions>,
    asked: bool,
    on_machine: bool,
) -> Vec<Arc<dyn Tool>> {
    let shared = || Arc::clone(sessions);
    let mut tools: Vec<Arc<dyn Tool>> = vec![
        Arc::new(Open {
            sessions: shared(),
            on_machine,
        }),
        Arc::new(ReadPage { sessions: shared() }),
        Arc::new(Close { sessions: shared() }),
    ];
    if asked {
        tools.push(Arc::new(LookAt { sessions: shared() }));
        tools.push(Arc::new(ActOn { sessions: shared() }));
    }
    tools
}

/// What the desktop app knows the page by as well.
fn name(env: &ToolEnv<'_>) -> String {
    format!("{}/{}", env.agent, env.thread)
}

fn key(env: &ToolEnv<'_>) -> String {
    format!("{}/{}", env.ctx.id(), name(env))
}

const NOTHING: &str = "no page is open";

fn listed(look: &Look) -> String {
    format!("{}\n{}\n\n{}", look.page.url, look.page.title, look.list)
}

fn told(read: &Read) -> String {
    format!("{}\n{}\n\n{}", read.page.url, read.page.title, read.text)
}

struct Open {
    sessions: Arc<Sessions>,
    on_machine: bool,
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
                if self.on_machine {
                    "It opens on the computer this conversation works on, which the person \
                     sees, and reaches what that computer reaches."
                } else if browser_policy() == NetworkPolicy::AnyNetwork {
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
                .read(&key(env), &name(env), env.run, url)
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
            let read = self.sessions.current(&key(env), &name(env), env.run).await;
            match read.map_err(|e| e.to_string())? {
                Some(read) => Ok(told(&read)),
                None => Ok(NOTHING.to_owned()),
            }
        })
    }
}

struct LookAt {
    sessions: Arc<Sessions>,
}

impl Tool for LookAt {
    fn name(&self) -> &'static str {
        LOOK
    }

    fn spec(&self) -> ToolSpec {
        ToolSpec {
            name: LOOK.to_owned(),
            description: "Lists what can be pressed and written in on the open page, each with a \
                          number for browser_act; what is in sight comes first."
                .to_owned(),
            input_schema: json!({
                "type": "object",
                "properties": { "find": { "type": "string", "description": "Only what has this in it." } }
            }),
            cache: false,
        }
    }

    fn family(&self) -> Family {
        BROWSER
    }

    fn needs_machine(&self) -> bool {
        false
    }

    fn call<'a>(
        &'a self,
        input: &'a Value,
        env: &'a ToolEnv<'a>,
    ) -> BoxFuture<'a, Result<String, String>> {
        Box::pin(async move {
            let find = input.get("find").and_then(Value::as_str).unwrap_or("");
            let (key, name) = (key(env), name(env));
            let seen = self.sessions.look(&key, &name, env.run, find).await;
            let seen = seen.map_err(|e| e.to_string())?;
            Ok(seen.as_ref().map_or_else(|| NOTHING.to_owned(), listed))
        })
    }
}

struct ActOn {
    sessions: Arc<Sessions>,
}

impl Tool for ActOn {
    fn name(&self) -> &'static str {
        ACT
    }

    fn spec(&self) -> ToolSpec {
        ToolSpec {
            name: ACT.to_owned(),
            description:
                "Does one thing on the open page and lists what there is then. Passwords, \
                          codes, cards, files, paying and deleting an account are the person's."
                    .to_owned(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "action": { "enum": ["click", "type", "select", "press", "scroll", "back", "forward"] },
                    "on": { "type": "integer", "description": "Its number, from browser_look." },
                    "text": { "type": "string", "description": "What to write in place of what is there, or the option to select." },
                    "submit": { "type": "boolean", "description": "Press Enter after writing." },
                    "key": { "enum": ["enter", "escape", "tab", "backspace", "space", "up", "down", "left", "right"] },
                    "screens": { "type": "number", "description": "How far to scroll; up is negative." }
                },
                "required": ["action"]
            }),
            cache: false,
        }
    }

    fn family(&self) -> Family {
        BROWSER
    }

    fn needs_machine(&self) -> bool {
        false
    }

    fn call<'a>(
        &'a self,
        input: &'a Value,
        env: &'a ToolEnv<'a>,
    ) -> BoxFuture<'a, Result<String, String>> {
        Box::pin(async move {
            let act: Act = serde_json::from_value(input.clone())
                .map_err(|e| format!("that is not something to do on a page: {e}"))?;
            let (key, name) = (key(env), name(env));
            let pointer = AgentPointer::of(env.db, env.ctx, env.agent).await;
            let who = Who {
                name: pointer.name,
                color: pointer.color,
            };
            let done = self.sessions.act(&key, &name, env.run, &act, &who).await;
            let seen = done.map_err(|e| e.to_string())?;
            Ok(seen.as_ref().map_or_else(|| NOTHING.to_owned(), listed))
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
