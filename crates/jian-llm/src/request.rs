//! One model call, in no provider's words.

use serde_json::Value;

/// What a runtime asks of a model. It holds the whole conversation: the library keeps none.
#[derive(Clone, Debug, PartialEq)]
pub struct Request {
    /// The provider's own id for the model (`claude-sonnet-4-5`, `gpt-5`, `gemini-2.5-pro`).
    pub model: String,
    /// The instructions, in order. Each block may be marked as a cache breakpoint.
    pub system: Vec<TextBlock>,
    /// The conversation so far, oldest first. It ends with what the model answers.
    pub messages: Vec<Message>,
    /// The tools the model may call.
    pub tools: Vec<ToolSpec>,
    /// How to sample.
    pub params: Params,
}

/// A piece of text that may end a cacheable prefix.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TextBlock {
    /// The text.
    pub text: String,
    /// Ask the provider to cache everything up to and including this block. Anthropic honors it
    /// (at most four marks count); OpenAI and Gemini cache on their own and ignore it.
    pub cache: bool,
}

impl TextBlock {
    /// Text with no cache mark.
    pub fn new(text: impl Into<String>) -> Self {
        Self {
            text: text.into(),
            cache: false,
        }
    }

    /// Text that ends a cacheable prefix.
    pub fn cached(text: impl Into<String>) -> Self {
        Self {
            text: text.into(),
            cache: true,
        }
    }
}

/// Who said a message. Tool results are the user's, as every provider has it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Role {
    /// A person, or the runtime on behalf of one, or a tool's result.
    User,
    /// The model.
    Assistant,
}

/// One turn of the conversation.
#[derive(Clone, Debug, PartialEq)]
pub struct Message {
    /// Who said it.
    pub role: Role,
    /// What it holds, in order.
    pub parts: Vec<Part>,
}

impl Message {
    /// A user message of plain text.
    pub fn user(text: impl Into<String>) -> Self {
        Self {
            role: Role::User,
            parts: vec![Part::Text(TextBlock::new(text))],
        }
    }

    /// An assistant message of plain text.
    pub fn assistant(text: impl Into<String>) -> Self {
        Self {
            role: Role::Assistant,
            parts: vec![Part::Text(TextBlock::new(text))],
        }
    }
}

/// A piece of a message.
#[derive(Clone, Debug, PartialEq)]
pub enum Part {
    /// Text.
    Text(TextBlock),
    /// An image the model reads.
    Image {
        /// `image/png`, `image/jpeg`, `image/gif` or `image/webp`.
        media_type: String,
        /// The bytes, base64 (standard alphabet, padded).
        data: String,
    },
    /// What the model thought, sent back with the turn it belongs to. Anthropic needs it, with
    /// its signature, for a turn that thought and called a tool; the others drop it.
    Thinking {
        /// The thinking text.
        text: String,
        /// The signature the provider gave it (`Event::ThinkingSignature`).
        signature: Option<String>,
    },
    /// Thinking the provider keeps to itself, sealed (`Event::RedactedThinking`). It goes back
    /// where it was, to Anthropic alone: a block missing between others is refused.
    RedactedThinking(String),
    /// A call the model made in an earlier turn.
    ToolUse {
        /// The call's id, as `Event::ToolCall` gave it.
        id: String,
        /// The tool's name.
        name: String,
        /// The arguments.
        input: Value,
    },
    /// What a call returned, in the user message that follows the call.
    ToolResult {
        /// The id of the call this answers.
        id: String,
        /// What the tool printed or the error it hit.
        text: String,
        /// The tool failed: the model is told so.
        is_error: bool,
    },
}

/// A tool the model may call.
#[derive(Clone, Debug, PartialEq)]
pub struct ToolSpec {
    /// The name the model calls it by.
    pub name: String,
    /// What it does, for the model.
    pub description: String,
    /// The arguments as a JSON Schema object. Under [`EXAMPLES`] it may carry calls that show how
    /// the tool is used: the providers that take them are sent them in their own field, and no
    /// provider reads the key.
    pub input_schema: Value,
    /// A cache breakpoint after the tools (Anthropic). Mark the last tool to cache all of them.
    pub cache: bool,
}

/// The key of a tool's schema that holds example inputs, an array of objects that fit the schema.
/// They say what a schema cannot: which optional arguments go together and how a string is
/// written. Each costs about what it weighs on every request that carries the tool.
pub const EXAMPLES: &str = "x-examples";

/// The tools of a request that are not shown to the model until a call loads them.
///
/// It says which and where; how that is written is each provider's: the ones that can add a
/// definition inside the conversation keep the cached prefix whole, and the rest are sent only
/// what was loaded, in the order it was.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct OnDemand {
    /// The names, of those in [`Request::tools`], that start hidden.
    pub deferred: Vec<String>,
    /// What was loaded so far. The call of each is in the messages with its result: one whose
    /// call is not there any more loads nothing.
    pub loads: Vec<Load>,
}

/// The tools one call brought in.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Load {
    /// The id of the call, as its [`Part::ToolUse`] and [`Part::ToolResult`] have it.
    pub call: String,
    /// The names it loaded, in order.
    pub tools: Vec<String>,
}

/// Sampling, limits and how the request is sent.
#[derive(Clone, Debug, PartialEq)]
pub struct Params {
    /// The most tokens the model may write, thinking included.
    pub max_tokens: u32,
    /// Randomness, `0.0..=2.0`. Left out when the model thinks (Anthropic refuses it then).
    pub temperature: Option<f32>,
    /// How hard the model thinks before answering, when it can.
    pub effort: Option<Effort>,
    /// Answer faster, at the vendor's higher price. Only for a model that
    /// [takes it](crate::takes_fast): another refuses the request.
    pub fast: bool,
    /// How to keep what this request repeats of the one before it. `None` for a request made once.
    pub cache: Option<Cache>,
    /// The tools the model is shown only once a call loads them.
    pub on_demand: OnDemand,
    /// Say it only in the forms every model of the provider takes: no deferred tools and no tool
    /// examples. For a request sent again after the provider refused one of them.
    pub plain: bool,
}

/// How a conversation's prefix is kept between requests. A provider reads a request from its
/// cache as far as it is, byte for byte, the start of one it has seen.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Cache {
    /// For how long. Anthropic is told; the others decide for themselves.
    pub hold: CacheHold,
    /// What requests that share a prefix have in common, for the providers that send those to the
    /// same place (OpenAI, xAI). It names nothing a person would recognise.
    pub key: String,
}

/// How long a prefix is kept after it was last read.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CacheHold {
    /// Five minutes: for agents that answer each other without a pause.
    FiveMinutes,
    /// An hour: for a conversation with a person, who goes away and comes back.
    Hour,
}

impl Default for Params {
    fn default() -> Self {
        Self {
            max_tokens: 4096,
            temperature: None,
            effort: None,
            fast: false,
            cache: None,
            on_demand: OnDemand::default(),
            plain: false,
        }
    }
}

/// How much thinking to ask for. Each provider turns it into its own knob: a level for the
/// Claudes that take one and for OpenAI, a token budget for the older Claudes and Gemini.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Effort {
    /// Next to none.
    Minimal,
    /// A little.
    Low,
    /// The usual.
    Medium,
    /// As much as the model wants.
    High,
    /// More than that, for long work.
    XHigh,
    /// All it can.
    Max,
}

impl Effort {
    /// Every level, weakest first.
    const ALL: [Self; 6] = [
        Self::Minimal,
        Self::Low,
        Self::Medium,
        Self::High,
        Self::XHigh,
        Self::Max,
    ];

    /// The level's name, as the vendors have it.
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Minimal => "minimal",
            Self::Low => "low",
            Self::Medium => "medium",
            Self::High => "high",
            Self::XHigh => "xhigh",
            Self::Max => "max",
        }
    }

    /// The level written as [`as_str`](Self::as_str) says it.
    #[must_use]
    pub fn parse(text: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|level| level.as_str() == text)
    }

    /// The thinking budget, in tokens, of the APIs that take a number.
    pub(crate) fn budget(self) -> u32 {
        match self {
            Self::Minimal => 1_024,
            Self::Low => 2_048,
            Self::Medium => 8_192,
            Self::High => 16_384,
            Self::XHigh => 24_576,
            Self::Max => 32_768,
        }
    }
}
