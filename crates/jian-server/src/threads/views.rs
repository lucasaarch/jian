//! The agent, thread and message as the protocol shows them.

use jian_core::MessagePart;
use jian_protocol::threads::{
    AgentSummary, AuthorView, MessagePartView, MessageView, ThreadOrigin, ThreadSummary,
};
use jian_store::{Agent, Author, Message, Thread};

pub(crate) fn agent_view(agent: &Agent) -> AgentSummary {
    AgentSummary {
        id: agent.id.to_string(),
        name: agent.name.clone(),
        description: agent.description.clone(),
        avatar: agent.avatar.clone(),
        role: agent.role.map(|role| role.as_str().to_owned()),
        instructions: Some(agent.instructions.clone()),
        archived: agent.archived,
        created_at: agent.created_at.clone(),
        updated_at: agent.updated_at.clone(),
    }
}

pub(crate) fn thread_view(thread: &Thread) -> ThreadSummary {
    ThreadSummary {
        id: thread.id.to_string(),
        seq: thread.seq,
        kind: thread.kind.as_str().to_owned(),
        title: thread.title.clone(),
        origin: thread.origin.as_ref().map(|o| ThreadOrigin {
            agent_id: o.agent.to_string(),
            channel: o.channel.clone(),
            external_id: o.external_id.clone(),
        }),
        created_at: thread.created_at.clone(),
        last_message_at: thread.last_message_at.clone(),
        parent_thread_id: thread.parent.as_ref().map(ToString::to_string),
        agents: thread.agents.iter().map(ToString::to_string).collect(),
        archived: thread.archived.then_some(true),
    }
}

pub(crate) fn part_view(part: &MessagePart) -> MessagePartView {
    match part {
        MessagePart::Text(text) => MessagePartView::Text { text: text.clone() },
        MessagePart::ToolCall { id, name, input } => MessagePartView::ToolCall {
            id: id.clone(),
            name: name.clone(),
            input: input.clone(),
        },
        MessagePart::ToolResult {
            id,
            text,
            is_error,
            ms,
        } => MessagePartView::ToolResult {
            id: id.clone(),
            text: text.clone(),
            is_error: *is_error,
            ms: *ms,
        },
        MessagePart::File {
            id,
            name,
            mime,
            size,
            kind,
        } => MessagePartView::File {
            id: id.clone(),
            name: name.clone(),
            mime: mime.clone(),
            size: *size,
            kind: kind.as_str().to_owned(),
        },
        MessagePart::Legacy { kind, json } => MessagePartView::Legacy {
            kind: kind.clone(),
            json: json.clone(),
        },
    }
}

pub(crate) fn message_view(message: &Message) -> MessageView {
    let (id, label) = match &message.author {
        Author::Agent(agent) => (Some(agent.to_string()), None),
        Author::External { id, label } => (Some(id.clone()), Some(label.clone())),
        Author::Owner | Author::System => (None, None),
    };
    MessageView {
        id: message.id.to_string(),
        thread_id: message.thread.to_string(),
        seq: message.seq,
        author: AuthorView {
            kind: message.author.kind().to_owned(),
            id,
            label,
        },
        parts: message.parts.iter().map(part_view).collect(),
        reply_to: message.reply_to.as_ref().map(ToString::to_string),
        client_key: message.client_key.clone(),
        created_at: message.created_at.clone(),
        edited_at: message.edited_at.clone(),
        deleted: message.deleted,
    }
}
