//! The files someone attached, as the model is shown them.
//!
//! They are shown with the message that brings them, in the turn that answers it. From then on that
//! message has only the line that names each ([`jian_store::HistoryRow`]), so a picture is not paid
//! for in every later turn, and `read_result` brings one back by the id in that line.

use jian_core::{FileKind, MessagePart};
use jian_llm::{Part, Role, TextBlock};
use jian_store::{AttachedImage, HistoryRow, Run, StoreError};

use super::Runner;
use crate::in_run::{Session, push};
use crate::results::{floor, result_room};
use crate::tools::result_tools::READ_RESULT;

const NO_IMAGES: &str = "you do not read images: say so if what it shows matters";
const TOO_LARGE: &str = "it is too large to be shown to you";

fn note(id: &str, why: &str) -> Part {
    Part::Text(TextBlock::new(format!("[file {id}: {why}]")))
}

impl Runner<'_> {
    /// Adds what is in the files of `row` after the line that names them. Text goes whole while it
    /// fits what one tool's result may take, all the files of the message together.
    pub(super) async fn show_files(&self, run: &Run, row: &HistoryRow, session: &mut Session) {
        // Only what was sent by someone else: an agent attaches nothing.
        if row.from_agent {
            return;
        }
        let mut room = result_room(self.model.context_window);
        let mut shown = Vec::new();
        for part in &row.parts {
            let MessagePart::File { id, name, kind, .. } = part else {
                continue;
            };
            let part = match kind {
                FileKind::Image => self.image(run, id).await,
                FileKind::Text => self.text(run, id, name, &mut room).await,
                FileKind::Other => continue,
            };
            // The message is answered all the same: what is missing is said.
            shown.push(part.unwrap_or_else(|error| {
                tracing::warn!(%error, "an attached file could not be shown to the model");
                note(id, "it could not be read")
            }));
        }
        if !shown.is_empty() {
            push(&mut session.conversation, Role::User, shown);
        }
    }

    /// The image `id` of the run's thread, or the line that says why it is not shown.
    pub(super) async fn image(&self, run: &Run, id: &str) -> Result<Part, StoreError> {
        if !self.model.images {
            return Ok(note(id, NO_IMAGES));
        }
        let image = self.db.attached_image(self.ctx, &run.thread, id).await?;
        Ok(match image {
            Some(AttachedImage::Image(media_type, data)) => Part::Image { media_type, data },
            Some(AttachedImage::TooLarge) => note(id, TOO_LARGE),
            None => note(id, "it is gone"),
        })
    }

    async fn text(
        &self,
        run: &Run,
        id: &str,
        name: &str,
        room: &mut usize,
    ) -> Result<Part, StoreError> {
        let Some(text) = self.db.attached_text(self.ctx, &run.thread, id).await? else {
            return Ok(note(id, "it is gone"));
        };
        let end = floor(&text, *room);
        *room -= end;
        let more = if end == text.len() {
            String::new()
        } else if self.tools.get(READ_RESULT).is_some() {
            let left = text.len() - end;
            format!("\n[{left} more bytes: {READ_RESULT} id={id} offset={end}]")
        } else {
            format!("\n[{} more bytes were left out]", text.len() - end)
        };
        Ok(Part::Text(TextBlock::new(format!(
            "[what is in {id}, {name}]\n{}{more}",
            &text[..end]
        ))))
    }
}
