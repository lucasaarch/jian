//! How big the request is, in tokens: what is counted, when it is summarized and how it is cut
//! when the provider says it does not fit.

use jian_llm::{Part, ToolSpec};

use super::Session;
use crate::context::{BYTES_PER_TOKEN, SUMMARY_AT_PERCENT, SUMMARY_FROM_PERCENT, estimate_tokens};

/// A summary that failed is tried again only once the request grew by this share, in percent.
const RETRY_GROWTH_PERCENT: u64 = 25;
/// And at most this many times in a run: each try is paid for.
const MAX_FAILURES: u8 = 2;
/// The least a model is given to write, whatever is left, and what is spared beside it.
const LEAST_ANSWER: u32 = 4_096;
const ANSWER_MARGIN: u64 = 1_000;
/// From what share of the size at which it is summarized an agent is told how full it is.
const WORTH_TELLING_PERCENT: u64 = 50;

impl Session {
    fn estimate(&self) -> u64 {
        let system: u64 = self.system().iter().map(|b| estimate_tokens(&b.text)).sum();
        let said: u64 = self
            .conversation
            .iter()
            .flat_map(|message| &message.parts)
            .map(part_tokens)
            .sum();
        let loaded = self.loads.iter().flat_map(|load| &load.tools);
        let loaded: u64 = loaded
            .filter_map(|name| self.catalog.spec(name))
            .map(tool_tokens)
            .sum();
        self.tools + loaded + system + said
    }

    /// Tokens the request holds, as the provider counts them.
    pub(super) fn size(&self) -> u64 {
        scaled(self.estimate(), self.scale)
    }

    /// The provider counted the request just sent.
    pub(crate) fn counted(&mut self, estimated: u64, tokens: u64) {
        if estimated > 0 && tokens > 0 {
            #[allow(clippy::cast_precision_loss, reason = "a ratio of token counts")]
            let scale = tokens as f64 / estimated as f64;
            self.scale = scale.clamp(0.2, 3.0);
        }
    }

    /// The estimate the next count is read against.
    pub(crate) fn measure(&self) -> u64 {
        self.estimate()
    }

    /// Whether to summarize before the next step: at `point` tokens, or before it when the agent
    /// said so.
    pub(crate) fn is_full(&self, point: u64) -> bool {
        let size = self.size();
        (size >= point || self.summary_wanted)
            && self.failures < MAX_FAILURES
            && size * 100 >= self.failed_at * (100 + RETRY_GROWTH_PERCENT)
    }

    /// The agent wants the conversation summarized, which holds `from` tokens or more. Whether it
    /// will be.
    pub(crate) fn want_summary(&mut self, from: u64) -> bool {
        self.summary_wanted = self.size() >= from;
        self.summary_wanted
    }

    /// Whether the agent has to be told now that it may have the conversation summarized: once, as
    /// it comes to hold `from` tokens.
    pub(crate) fn nearly_full(&mut self, from: u64) -> bool {
        let now = !self.told_nearly_full && self.size() >= from;
        self.told_nearly_full |= now;
        now
    }

    /// How much of what a model reads, `window` tokens, is left for what it writes, at most `most`.
    /// What is counted before the provider has counted anything is an estimate, so some is spared.
    pub(crate) fn answer_room(&self, window: u32, most: u32) -> u32 {
        let held = self.size() * 105 / 100 + ANSWER_MARGIN;
        let left = u64::from(window).saturating_sub(held);
        most.min(u32::try_from(left).unwrap_or(u32::MAX))
            .max(most.min(LEAST_ANSWER))
    }

    pub(crate) fn failed(&mut self) {
        self.summary_wanted = false;
        self.failures += 1;
        self.failed_at = self.size();
    }

    /// How near the conversation is to being summarized, once it is worth knowing: an agent that
    /// cannot see it fill up cannot choose to finish something first. `more` are the bytes of what
    /// the turn still adds.
    pub(crate) fn fullness(&self, more: usize, point: u64) -> Option<String> {
        let more = scaled(more as u64 / BYTES_PER_TOKEN, self.scale);
        let share = (self.size() + more) * 100 / point.max(1);
        (share >= WORTH_TELLING_PERCENT).then(|| {
            format!(
                "This conversation is at about {}% of the size at which Jian summarizes it.",
                share.min(100)
            )
        })
    }

    /// The provider says the request does not fit: what was reckoned is too little. Cuts older
    /// results to a size that fits by a stricter reckoning; `false` when there is none to cut.
    pub(crate) fn too_long(&mut self, window: u32, output: u32) -> bool {
        #[allow(clippy::cast_precision_loss, reason = "a ratio of token counts")]
        let full = f64::from(window) / self.estimate().max(1) as f64;
        self.scale = (self.scale * 1.3).max(full * 1.05);
        self.shed(window, output)
    }

    /// Cuts what this run's older steps returned, when the request would not fit at all;
    /// whether anything was cut. The newest step stays whole: the model is about to read it. What the model thought goes
    /// with the cut: a provider refuses thinking whose past was changed, and takes none at all.
    pub(crate) fn shed(&mut self, window: u32, output: u32) -> bool {
        let limit = u64::from(window.saturating_sub(output));
        let newest = self.conversation.len().saturating_sub(1);
        let mut cut = false;
        for at in 0..newest {
            if self.size() <= limit {
                break;
            }
            for part in &mut self.conversation[at].parts {
                if let Part::ToolResult { text, .. } = part {
                    let short = crate::results::fit(text, 400, None);
                    cut |= short != *text;
                    *text = short;
                }
            }
        }
        if cut {
            // What is above is no longer what it was.
            self.given.clear();
            for message in &mut self.conversation {
                message.parts.retain(|part| {
                    !matches!(part, Part::Thinking { .. } | Part::RedactedThinking(_))
                });
            }
            self.conversation
                .retain(|message| !message.parts.is_empty());
        }
        cut
    }
}

/// Where a conversation with a model that reads `window` tokens is summarized at the latest.
pub(crate) fn compact_point(window: u32) -> u64 {
    u64::from(window) * SUMMARY_AT_PERCENT / 100
}

/// Where the agent may have it summarized.
pub(crate) fn summary_from(window: u32) -> u64 {
    u64::from(window) * SUMMARY_FROM_PERCENT / 100
}

#[allow(
    clippy::cast_precision_loss,
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "an estimate of tokens, which is never negative nor near the limits"
)]
fn scaled(tokens: u64, scale: f64) -> u64 {
    (tokens as f64 * scale) as u64
}

pub(super) fn tool_tokens(tool: &ToolSpec) -> u64 {
    estimate_tokens(&tool.name)
        + estimate_tokens(&tool.description)
        + estimate_tokens(&tool.input_schema.to_string())
}

fn part_tokens(part: &Part) -> u64 {
    match part {
        Part::Text(block) => estimate_tokens(&block.text),
        // A picture's cost follows its size in pixels, which is not known here: the most it takes.
        Part::Image { .. } => 1_600,
        Part::Thinking { text, signature } => {
            let signed = signature.as_ref().map_or(0, String::len) as u64;
            estimate_tokens(text) + signed / BYTES_PER_TOKEN
        }
        Part::ToolUse { name, input, .. } => {
            estimate_tokens(name) + estimate_tokens(&input.to_string())
        }
        Part::RedactedThinking(data) => estimate_tokens(data),
        Part::ToolResult { text, .. } => estimate_tokens(text),
    }
}
