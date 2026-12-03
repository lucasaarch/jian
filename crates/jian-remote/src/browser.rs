//! The pages a machine holds for the gateway, by the id `open` answered: the desktop app's web
//! view, driven by an agent of the gateway as the gateway drives a page of its own. The gateway
//! keeps which page is whose conversation; here a page is only an id, gone at `close` and when
//! the connection goes away, since a gateway that reconnects has forgotten what it held.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError};

use base64::Engine as _;
use jian_browser::act::{Input, Key};
use jian_browser::{Browser, BrowserError, Session, Who};
use jian_protocol::machine::{
    BrowserAnswer, BrowserInput, BrowserKey, BrowserProblem, BrowserTask, RESULT_BUDGET_BYTES,
};
use tokio::task::JoinHandle;

use crate::random;

/// A page, which one operation at a time uses. `None` once it was closed under a waiting one.
type Held = Arc<tokio::sync::Mutex<Option<Box<dyn Session>>>>;

/// What an answer's own fields add around a text or the bytes, in bytes, under the result's budget.
const ANSWER_SLACK: usize = 4_000;

/// The pages of the browser the worker was given, if any.
pub struct Pages {
    browser: Option<Arc<dyn Browser>>,
    held: Mutex<HashMap<String, Held>>,
}

impl Pages {
    /// No page yet, of `browser` if there is one.
    pub fn new(browser: Option<Arc<dyn Browser>>) -> Self {
        Self {
            browser,
            held: Mutex::default(),
        }
    }

    /// Whether there is a browser to offer the gateway.
    pub fn offered(&self) -> bool {
        self.browser.is_some()
    }

    fn held(&self) -> std::sync::MutexGuard<'_, HashMap<String, Held>> {
        self.held.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn keep(&self, session: Box<dyn Session>) -> BrowserAnswer {
        let page = random::hex(12);
        self.held().insert(
            page.clone(),
            Arc::new(tokio::sync::Mutex::new(Some(session))),
        );
        BrowserAnswer::Opened { page }
    }

    /// Runs one operation and answers it; a failure is an answer too.
    pub async fn run(&self, task: &BrowserTask) -> BrowserAnswer {
        let Some(browser) = &self.browser else {
            return failed(&BrowserError::Unsupported(
                "this machine has no browser".into(),
            ));
        };
        let page = match task {
            BrowserTask::Open { name } => {
                let opened = match name {
                    Some(name) => browser.open_named(name).await,
                    None => browser.open().await,
                };
                return opened.map_or_else(|error| failed(&error), |session| self.keep(session));
            }
            BrowserTask::Front { name } => {
                return match browser.front(name).await {
                    Ok(Some(session)) => self.keep(session),
                    Ok(None) => BrowserAnswer::Done,
                    Err(error) => failed(&error),
                };
            }
            BrowserTask::Close { page } => {
                let held = self.held().remove(page);
                if let Some(held) = held
                    && let Some(session) = held.lock().await.take()
                {
                    session.close().await;
                }
                return BrowserAnswer::Done;
            }
            other => other.page().unwrap_or_default(),
        };
        let Some(held) = self.held().get(page).cloned() else {
            return failed(&BrowserError::Closed);
        };
        let mut guard = held.lock().await;
        let Some(session) = guard.as_mut() else {
            return failed(&BrowserError::Closed);
        };
        on(session.as_mut(), task)
            .await
            .unwrap_or_else(|error| failed(&error))
    }

    /// Closes every page, each on its own task so a page busy with an operation holds up none of
    /// the others nor the caller. The handles are for a caller that waits for them.
    pub fn close_all(&self) -> Vec<JoinHandle<()>> {
        self.held()
            .drain()
            .map(|(_, held)| {
                tokio::spawn(async move {
                    if let Some(session) = held.lock().await.take() {
                        session.close().await;
                    }
                })
            })
            .collect()
    }
}

/// An operation on a page that is there.
async fn on(session: &mut dyn Session, task: &BrowserTask) -> Result<BrowserAnswer, BrowserError> {
    Ok(match task {
        BrowserTask::Navigate { url, .. } => page(session.navigate(url).await?),
        BrowserTask::Page { .. } => page(session.page().await?),
        BrowserTask::Evaluate { expression, .. } => BrowserAnswer::Value {
            value: session.evaluates().evaluate(expression).await?,
        },
        BrowserTask::Input { input, .. } => BrowserAnswer::Input {
            done: session.input(input_of(input)).await?,
        },
        BrowserTask::Text { .. } => BrowserAnswer::Text {
            text: fitted(session.text().await?),
        },
        BrowserTask::Screenshot { .. } => bytes(&session.screenshot().await?, "screenshot")?,
        BrowserTask::Pdf { .. } => bytes(&session.pdf().await?, "PDF")?,
        BrowserTask::Dress { name, color, .. } => {
            session.dress(&Who {
                name: name.clone(),
                color: color.clone(),
            });
            BrowserAnswer::Done
        }
        BrowserTask::Leave { .. } => {
            session.leave();
            BrowserAnswer::Done
        }
        BrowserTask::Rest { .. } => BrowserAnswer::Rest {
            told: session.rest().await,
        },
        BrowserTask::Follow { .. } => {
            session.follow().await?;
            BrowserAnswer::Done
        }
        BrowserTask::Open { .. } | BrowserTask::Front { .. } | BrowserTask::Close { .. } => {
            BrowserAnswer::Done
        }
    })
}

fn page(page: jian_browser::Page) -> BrowserAnswer {
    BrowserAnswer::Page {
        url: page.url,
        title: page.title,
    }
}

/// The text cut to what one result carries once escaped as JSON: the start of a page is what it
/// is about.
fn fitted(mut text: String) -> String {
    let budget = RESULT_BUDGET_BYTES - ANSWER_SLACK;
    loop {
        let weight = serde_json::to_string(&text).map_or(text.len(), |json| json.len());
        if weight <= budget {
            return text;
        }
        let mut keep = text.len() * budget / weight;
        while !text.is_char_boundary(keep) {
            keep -= 1;
        }
        text.truncate(keep);
    }
}

/// A screenshot or a PDF, refused when it would not fit in one result.
fn bytes(bytes: &[u8], what: &str) -> Result<BrowserAnswer, BrowserError> {
    let base64 = base64::engine::general_purpose::STANDARD.encode(bytes);
    if base64.len() > RESULT_BUDGET_BYTES - ANSWER_SLACK {
        return Err(BrowserError::Refused(format!(
            "The {what} is too large to bring back from the machine ({} KB).",
            bytes.len() / 1024
        )));
    }
    Ok(BrowserAnswer::Bytes { base64 })
}

fn input_of(input: &BrowserInput) -> Input {
    match input {
        BrowserInput::Click { x, y } => Input::Click { x: *x, y: *y },
        BrowserInput::Point { x, y, press } => Input::Point {
            x: *x,
            y: *y,
            press: *press,
        },
        BrowserInput::Text { text } => Input::Text(text.clone()),
        BrowserInput::Key { key } => Input::Key(match key {
            BrowserKey::Enter => Key::Enter,
            BrowserKey::Escape => Key::Escape,
            BrowserKey::Tab => Key::Tab,
            BrowserKey::Backspace => Key::Backspace,
            BrowserKey::Space => Key::Space,
            BrowserKey::Up => Key::Up,
            BrowserKey::Down => Key::Down,
            BrowserKey::Left => Key::Left,
            BrowserKey::Right => Key::Right,
        }),
    }
}

fn failed(error: &BrowserError) -> BrowserAnswer {
    let (problem, message) = match error {
        BrowserError::Launch(message) => (BrowserProblem::Launch, message.clone()),
        BrowserError::Blocked(message) => (BrowserProblem::Blocked, message.clone()),
        BrowserError::Refused(message) => (BrowserProblem::Refused, message.clone()),
        BrowserError::Network(message) => (BrowserProblem::Network, message.clone()),
        BrowserError::Unsupported(message) => (BrowserProblem::Unsupported, message.clone()),
        BrowserError::Closed => (BrowserProblem::Closed, String::new()),
    };
    BrowserAnswer::Failed { problem, message }
}
