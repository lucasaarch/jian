//! The run's two ways through the thread: what it writes and what others wrote since it looked.

use jian_core::{MessagePart, MessageParts};
use jian_store::{Run, StoreError};

use crate::in_run::Session;

use super::history::push_row;
use super::{RunEvent, Runner};

impl Runner<'_> {
    /// Writes one message of the run to the thread. The key makes a retried step write once.
    /// `Ok(seq)` is where it sits in the thread; `Err` is why the run cannot go on.
    pub(super) async fn post(
        &self,
        run: &Run,
        step: u32,
        half: &str,
        parts: Vec<MessagePart>,
    ) -> Result<Result<i64, String>, StoreError> {
        let parts = match MessageParts::new(parts) {
            Ok(parts) => parts,
            Err(error) => return Ok(Err(error.to_string())),
        };
        let key = format!("run:{}:{step}:{half}", run.id);
        let Some(posted) = self
            .db
            .post_agent_message(self.ctx, &run.thread, &run.agent, parts, Some(key))
            .await?
        else {
            return Ok(Err("the agent is no longer in the thread".to_owned()));
        };
        // `seen` stays where it is: a message another wrote just before this one is not read
        // yet, and the run's own messages are skipped by author when they are read.
        let seq = posted.message.seq;
        if posted.created {
            self.events.emit(RunEvent::Message(posted.message)).await;
        }
        Ok(Ok(seq))
    }

    /// Adds what others wrote since the run last looked. How many messages that was.
    pub(super) async fn read_new(
        &self,
        run: &Run,
        session: &mut Session,
    ) -> Result<usize, StoreError> {
        let mut rows = self
            .db
            .history_page(self.ctx, &run.thread, session.seen, None, 50)
            .await?;
        rows.reverse();
        let mut added = 0;
        for row in &rows {
            session.seen = session.seen.max(row.seq);
            if row.agent.as_deref() == Some(run.agent.as_str()) || row.text.trim().is_empty() {
                continue;
            }
            session.asked(&row.text);
            push_row(&mut session.conversation, row, run.agent.as_str());
            self.show_files(run, row, session).await;
            added += 1;
        }
        Ok(added)
    }
}
