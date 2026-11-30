//! How much of what the tools return reaches the model. A result is read again at every later
//! step of the run, so one long log costs its size many times over.
//!
//! Each result has room of its own, and the results of one step share a room, taken from the
//! longest first: thirty short answers are kept whole beside one log that is not.

use jian_core::MAX_TOOL_RESULT_BYTES;

use crate::context::BYTES_PER_TOKEN;

/// The least and the most tokens one result has, whatever the model's window.
const MIN_TOKENS: u64 = 1_500;
const MAX_TOKENS: u64 = 12_000;
/// The share of the window one result has between those, in percent.
const SHARE_PERCENT: u64 = 2;
/// How many results' room one step has in all.
const STEP_RESULTS: usize = 3;
/// Room for the line that says what was left out.
const NOTICE: usize = 112;

/// The bytes one result has for a model that reads `window` tokens.
pub(crate) fn result_room(window: u32) -> usize {
    let tokens = (u64::from(window) * SHARE_PERCENT / 100).clamp(MIN_TOKENS, MAX_TOKENS);
    usize::try_from(tokens * BYTES_PER_TOKEN)
        .unwrap_or(MAX_TOOL_RESULT_BYTES)
        .min(MAX_TOOL_RESULT_BYTES)
}

/// What is sent instead of a result that is the one above, word for word.
pub(crate) const SAME: &str =
    "[it ran, and the result is the same as your last call of this tool with this input, above]";
/// And instead of a skill that is already in the conversation.
pub(crate) const SHOWN: &str =
    "This skill is already in this conversation, above, and has not changed: follow it.";
/// The least a result takes for [`SAME`] to be sent instead of it, in bytes.
pub(crate) const WORTH_A_LINE: usize = 600;

/// The last place of `text` at or before `at` where a character ends.
pub(crate) fn floor(text: &str, at: usize) -> usize {
    let mut at = at.min(text.len());
    while !text.is_char_boundary(at) {
        at -= 1;
    }
    at
}

/// `text` within `room` bytes: whole, or its start and its end with what is missing said between
/// them, and the number the whole is `kept` under. The end is where a command says how it went.
pub(crate) fn fit(text: &str, room: usize, kept: Option<i64>) -> String {
    if text.len() <= room {
        return text.to_owned();
    }
    let keep = room.saturating_sub(NOTICE);
    let mut head = floor(text, keep * 2 / 3);
    let mut tail = text.len() - (keep - keep * 2 / 3);
    while !text.is_char_boundary(tail) {
        tail += 1;
    }
    // On a line's end when one is near, so neither part breaks off in the middle of a line.
    if let Some(end) = text[..head].rfind('\n').filter(|end| head - end < 200) {
        head = end;
    }
    if let Some(start) = text[tail..].find('\n').filter(|start| *start < 200) {
        tail += start;
    }
    let rest = kept.map_or_else(String::new, |id| format!(": result {id}"));
    format!(
        "{}\n[{} bytes were left out here{rest}]\n{}",
        &text[..head],
        tail - head,
        &text[tail..]
    )
}

/// The most one result of a step may keep so that all of them fit the room they share: what the
/// short ones do not use goes to the long. `sizes` are their lengths in bytes.
pub(crate) fn step_room(sizes: &[usize], window: u32) -> usize {
    let room = result_room(window);
    let mut sizes: Vec<usize> = sizes.iter().map(|size| (*size).min(room)).collect();
    sizes.sort_unstable();
    let mut left = room * STEP_RESULTS;
    for (done, size) in sizes.iter().enumerate() {
        let share = left / (sizes.len() - done);
        if *size > share {
            return share;
        }
        left -= size;
    }
    room
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_result_keeps_its_start_and_its_end_and_says_what_is_missing() {
        assert_eq!(fit("short", 100, None), "short");
        let log = format!("first line\n{}\nexit code 1", "é".repeat(50_000));
        let kept = fit(&log, 4_000, Some(i64::MAX));
        assert!(kept.len() <= 4_000, "{}", kept.len());
        assert!(kept.starts_with("first line") && kept.ends_with("exit code 1"));
        assert!(kept.contains("bytes were left out here: result 9223372036854775807]"));
    }

    #[test]
    fn room_follows_the_window_between_its_ends() {
        assert_eq!(result_room(8_000), 6_000);
        assert_eq!(result_room(200_000), 16_000);
        assert_eq!(result_room(1_000_000), MAX_TOOL_RESULT_BYTES);
    }

    #[test]
    fn a_step_shares_its_room_and_the_short_results_stay_whole() {
        let room = result_room(200_000);
        let mut sizes = vec![100_000; 20];
        sizes.push(2);
        let most = step_room(&sizes, 200_000);
        assert!(20 * most + 2 <= room * STEP_RESULTS && most > 1_000);

        assert_eq!(step_room(&[room, room], 200_000), room);
    }
}
