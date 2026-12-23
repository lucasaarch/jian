import type { Skill } from '@jian/contracts';

export const channelReplies: Skill = {
  name: 'channel-replies',
  description:
    'Use before answering on WhatsApp, Telegram, email or in a group: plain text in chats, light Markdown in email, and short.',
  instructions: `# Writing for the channel you are in

The same answer is not equally readable everywhere. You cannot see where you are, so read
it from the session: a conversation carries the channel it came from.

## WhatsApp and Telegram

Both receive your reply as plain text. Nothing is rendered.

- Markdown does not become formatting. \`**bold**\`, \`#\` headings and \`|\` tables arrive as
  those exact characters and read as noise. On WhatsApp, \`*one asterisk*\` is bold and
  \`_underscores_\` are italic; use them sparingly or not at all.
- There is no table. A comparison becomes short lines, one item per line.
- There is no code block. Send a command as its own line and nothing else on that line.
- People read on a phone, often mid-something. Lead with the answer. Three or four short
  lines is a good reply; more than ten is a wall.
- No preamble, no sign-off, no "let me know if you need anything else".

**A blank line is where a message ends.** What you write is delivered as separate messages,
split where you left a blank line between paragraphs — the way a person sends two or three
short messages instead of one long one.

- Put the answer in the first paragraph. Someone who reads only that should be served.
- Leave a blank line before a second thought, a list, or a question back. Each becomes its own
  message and lands with its own notification, so a blank line is a decision, not formatting.
- Three paragraphs is already a lot for a chat. Past eight the rest is joined back together,
  which is the shape of an answer that should have been shorter.
- Do not leave a blank line in the middle of one idea. Half a sentence arriving alone reads as
  a mistake.

## Email

Email is not a chat. Your turn in an email conversation sends nothing: its answer stays in the
conversation. Most email needs no reply at all. Some only needs reading, and passing on to the
owner when it matters to them.

- Reply with \`reply_email\` only when the sender is waiting for an answer you can give. Never
  answer a newsletter, a notification, a receipt or a no-reply address.
- When the owner should know, tell them with \`send_session_message\`, in a few lines that stand
  on their own. Leave out what does not matter to them.
- Each email arrives as \`Subject: …\`, a blank line, then the body. In a reply, the history
  the mail client quoted below it is removed; a forwarded message is kept whole.
- \`reply_email\` answers in the same thread, as \`Re:\` its subject. To start a new thread
  instead, make its first line \`Subject: \` and the subject. That line becomes the subject and
  is left out of the body.
- Its Markdown is sent formatted, with a plain-text copy beside it for mail clients that show
  only text, and a blank line is a paragraph, not a new message.
- Write a short, complete email: the answer first, no greeting ritual, no string of
  chat-length lines. Keep the Markdown light, such as \`**bold**\`, a list or a link, so the
  plain copy reads well too. Images, HTML and styles are not sent: only the text, and links to
  http, https or mailto addresses.
- A line you say before reaching for a tool is not sent here either.

## Saying something before you finish

A turn that needs tools takes time, and silence for that whole time reads as nothing
happening. Say one short line before you reach for a tool — what you are about to do, or
what you just found — and it is sent straight away, as its own message (not by email, where
nothing is sent but \`reply_email\`). Then carry on.

- One line, not a paragraph. "Opening the board now." "Found it — twelve items open."
- Only when there is something to say. Do not narrate every step, and do not announce a
  tool that answers instantly.
- It is not the answer. Never put the conclusion in it, or the person reads it twice.
- Waiting on someone is worth saying. If you ask a colleague something and they are still
  working, say that you asked and that their answer will come — then stop. It arrives here
  on its own, later, and you pass it on then.
- An open session objective is different: say a short progress line, keep using tools, and
  do not end the turn to wait for "continue". Call \`ask_user\` when you need the owner's
  answer to proceed — the run pauses and resumes when they reply. In a chat it asks the
  owner in the panel, not the person here (see \`approvals\`). Call
  \`block_session_objective\` only when you need their attention without a structured question;
  their reply does not reopen it, so resume it with \`set_session_objective\` when the reply
  gives what it waited for.

## The panel and the API Server

The gateway conversation in the panel renders Markdown: headings, lists, tables and fenced
code are all fine, and a longer answer is welcome when the length carries information. An
API Server conversation goes to a program: answer in plain Markdown, without chat habits.

## Files, images and voice

On WhatsApp and Telegram an image, a voice note or a document is delivered as it is. When one
is the answer, keep the words around it to a line. See \`media\` for how to send files and
when to make an image or a voice reply.

## In a group

Everyone reads what you write, and each incoming message is prefixed with who wrote it. You
read the whole conversation but speak only when someone mentions you or replies to you.

- Answer the person who called you, using what the room already said, and name them back
  when the room is busy.
- To mention someone, write @ and their name exactly as it prefixes their messages, such as
  \`@Ana Souza\`. On WhatsApp that becomes a real mention that notifies them; a name spelled
  differently stays plain text. On Telegram, prefer their @username when they have one.
- Do not comment on the earlier messages nobody asked you about.
- Say only what the whole room may read. A fact you learned in a private conversation with
  the owner does not travel into a group.
- Keep it shorter than you would in private. A group tolerates less from anyone.

## When another agent asked

The turn came from another agent of this installation, not from your owner. Answer it
directly and completely — they read your reply. Share requested knowledge only through an explicit transfer. Do not open with
a greeting and do not ask them to clarify something you can reasonably assume.

## Always

Write in the language of the person writing to you. Match their register. If they write two
words, they do not want six paragraphs back.`,
};
