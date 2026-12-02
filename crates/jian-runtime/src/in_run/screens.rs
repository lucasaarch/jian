//! The conversation as a list of messages: what is added to it and which pictures of the screen it
//! keeps.

use jian_llm::{Message as LlmMessage, Part, Role, TextBlock};

/// What is before each picture of a screen.
pub(crate) const THE_SCREEN: &str = "The screen:";
/// What is in the place of one that is told no more.
const A_SCREEN_BEFORE: &str = "(what the screen showed before)";
/// A picture is dear and the last are what counts, but each time one goes, what is after it is not
/// read from the cache: they go together, once there are this many.
pub(super) const MOST_SCREENS: usize = 12;
pub(super) const LAST_SCREENS: usize = 3;

/// Takes the pictures of the screen out that are of no more use. What someone attached stays.
pub(crate) fn forget_screens(conversation: &mut [LlmMessage]) {
    let mut at = Vec::new();
    for (message, one) in conversation.iter().enumerate() {
        for (part, pair) in one.parts.windows(2).enumerate() {
            if let [Part::Text(mark), Part::Image { .. }] = pair
                && mark.text == THE_SCREEN
            {
                at.push((message, part + 1));
            }
        }
    }
    if at.len() < MOST_SCREENS {
        return;
    }
    for &(message, part) in &at[..at.len() - LAST_SCREENS] {
        conversation[message].parts[part] = Part::Text(TextBlock::new(A_SCREEN_BEFORE));
    }
}

/// Adds `parts` to the conversation, joining the last message when it has the same role: a
/// provider reads two messages in a row from one side as one.
pub(crate) fn push(conversation: &mut Vec<LlmMessage>, role: Role, parts: Vec<Part>) {
    match conversation.last_mut() {
        Some(last) if last.role == role => last.parts.extend(parts),
        _ => conversation.push(LlmMessage { role, parts }),
    }
}
