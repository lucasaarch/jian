use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// One operation on the machine's browser, as `jian_browser`'s `Browser` and `Session` have them:
/// the gateway drives a page on the person's computer as it drives one of its own. A page is named
/// by the id an `open` or a `front` answered; the worker forgets it at `close` and when its socket
/// goes away, and an id it does not hold answers [`BrowserProblem::Closed`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(tag = "op", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum BrowserTask {
    /// A new page, or the one of that name a person sees too. Answers [`BrowserAnswer::Opened`].
    Open {
        /// The conversation's page, `agent/thread`; a page of its own when absent.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        name: Option<String>,
    },
    /// What the person has in front of them in the conversation of that name.
    /// [`BrowserAnswer::Opened`], or [`BrowserAnswer::Done`] when there is nothing there.
    Front {
        /// The conversation's page, `agent/thread`.
        name: String,
    },
    /// Loads `url` and waits for it. Answers [`BrowserAnswer::Page`].
    Navigate {
        /// The page.
        page: String,
        /// Where to.
        url: String,
    },
    /// Where the page is now. Answers [`BrowserAnswer::Page`].
    Page {
        /// The page.
        page: String,
    },
    /// Runs a script of the gateway's in the page. Answers [`BrowserAnswer::Value`].
    Evaluate {
        /// The page.
        page: String,
        /// The script, an expression.
        expression: String,
    },
    /// A click or a key, made as a hand makes one. Answers [`BrowserAnswer::Input`].
    Input {
        /// The page.
        page: String,
        /// What to make.
        input: BrowserInput,
    },
    /// The text a person would read. Answers [`BrowserAnswer::Text`].
    Text {
        /// The page.
        page: String,
    },
    /// The window as a PNG. Answers [`BrowserAnswer::Bytes`].
    Screenshot {
        /// The page.
        page: String,
    },
    /// The page as a PDF. Answers [`BrowserAnswer::Bytes`].
    Pdf {
        /// The page.
        page: String,
    },
    /// Whose pointer is shown over the page. Answers [`BrowserAnswer::Done`].
    Dress {
        /// The page.
        page: String,
        /// The agent's name.
        name: String,
        /// Its color, `#rrggbb`.
        color: String,
    },
    /// The agent's pointer leaves the page, which stays. Answers [`BrowserAnswer::Done`].
    Leave {
        /// The page.
        page: String,
    },
    /// What was done is over. Answers [`BrowserAnswer::Rest`].
    Rest {
        /// The page.
        page: String,
    },
    /// Goes on in the page this one opened, if it did. Answers [`BrowserAnswer::Done`].
    Follow {
        /// The page.
        page: String,
    },
    /// Closes the page. Answers [`BrowserAnswer::Done`], for a page already gone too.
    Close {
        /// The page.
        page: String,
    },
}

impl BrowserTask {
    /// The page the operation is on; none for the two that name a conversation's.
    pub fn page(&self) -> Option<&str> {
        match self {
            Self::Open { .. } | Self::Front { .. } => None,
            Self::Navigate { page, .. }
            | Self::Page { page }
            | Self::Evaluate { page, .. }
            | Self::Input { page, .. }
            | Self::Text { page }
            | Self::Screenshot { page }
            | Self::Pdf { page }
            | Self::Dress { page, .. }
            | Self::Leave { page }
            | Self::Rest { page }
            | Self::Follow { page }
            | Self::Close { page } => Some(page),
        }
    }
}

/// A click or a key in a page, in CSS pixels of its window.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum BrowserInput {
    /// A click at a point.
    Click {
        /// From the left.
        x: f64,
        /// From the top.
        y: f64,
    },
    /// The agent's pointer alone at a point.
    Point {
        /// From the left.
        x: f64,
        /// From the top.
        y: f64,
        /// Whether it presses there.
        press: bool,
    },
    /// Text, where the page has the focus.
    Text {
        /// What is typed.
        text: String,
    },
    /// A key, where the page has the focus.
    Key {
        /// Which.
        key: BrowserKey,
    },
}

/// The keys that may be pressed alone.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "lowercase")]
#[allow(missing_docs, reason = "each is the key it is called")]
pub enum BrowserKey {
    Enter,
    Escape,
    Tab,
    Backspace,
    Space,
    Up,
    Down,
    Left,
    Right,
}

/// What a [`BrowserTask`] came to, in the result's `browser`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(
    tag = "answer",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum BrowserAnswer {
    /// The page's id, for the operations on it.
    Opened {
        /// The id.
        page: String,
    },
    /// Done, with nothing to say; for `front`, there is no page in front.
    Done,
    /// Where the page is.
    Page {
        /// Its address, after redirects.
        url: String,
        /// Its title, empty when it has none.
        title: String,
    },
    /// What a script came to.
    Value {
        /// As JSON.
        #[ts(type = "unknown")]
        value: serde_json::Value,
    },
    /// Whether the engine had the input to make.
    Input {
        /// False where nothing was done.
        done: bool,
    },
    /// What there is to tell of what came of the page's work besides the page.
    Rest {
        /// Said for the agent.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        told: Option<String>,
    },
    /// The page's text.
    Text {
        /// At most `jian_browser::MAX_TEXT_CHARS` characters.
        text: String,
    },
    /// A screenshot or a PDF.
    Bytes {
        /// Its bytes, as base64.
        base64: String,
    },
    /// The operation failed.
    Failed {
        /// Of what kind.
        problem: BrowserProblem,
        /// Why, for a person to read.
        message: String,
    },
}

/// Why a browser operation failed, as `jian_browser::BrowserError` has it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub enum BrowserProblem {
    /// The browser would not start.
    Launch,
    /// The address is not one the page may reach.
    Blocked,
    /// What was asked was not done, for a reason that says what to do instead.
    Refused,
    /// The site did not answer.
    Network,
    /// The engine cannot run the page.
    Unsupported,
    /// The page is gone: closed, or never held by this worker.
    Closed,
}
