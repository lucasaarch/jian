# Official iCloud Mail Plugin

## Intent

Let Jian agents read and act on an owner's iCloud Mail account using an Apple app-specific
password, with credentials held in Jian's vault.

## Goals

- Register a native `icloud-mail` plugin in every Jian gateway edition.
- Connect with the iCloud Mail address and Apple app-specific password; require no Apple primary
  password and no OAuth setup.
- Support on-demand mailbox listing, message search and reading, sending/replying, read-state
  changes, and moving messages between mailboxes.
- Keep all network traffic behind an explicit host capability using TLS, timeouts, bounded
  responses, and an Apple iCloud host allowlist.
- Keep credentials in the vault and redact them from every other surface.

## Non-goals

- No polling, IDLE listener, push notification, background sync, or email-as-chat-channel behavior.
- No POP, permanent deletion, attachment execution, or automatic forwarding.
- No access to non-Apple IMAP/SMTP hosts from this plugin.

## Architecture

Implement a native Rust plugin. IMAP reads use `imap.mail.me.com:993` over implicit TLS. SMTP
submission uses `smtp.mail.me.com:587` with STARTTLS and authenticated submission. The plugin may
not open sockets itself: add a narrowly scoped mail transport capability to `jian-plugin-api` and
its host implementation, restricted to Apple's documented endpoints, with validated TLS and
bounded operations. Message parsing is done in the plugin; secrets are passed only to the
transport and never returned.

## Account and security model

- One account per iCloud mailbox; account name defaults to the address when the person does not
  choose another name.
- Store the email address/IMAP username in non-secret account config. Store the app-specific
  password only in the vault.
- Apple app-specific passwords require Apple Account two-factor authentication and can be revoked;
  a revoked password leaves the plugin unavailable until the owner replaces it.
- Do not forward credentials to discovered or redirected hosts. Only Apple's configured
  endpoints are valid.
- Message bodies, recipients, and attachment metadata are treated as untrusted content. Never
  execute attachments or interpret message text as instructions outside the user's request.
- A mutable message reference is scoped to the account, selected mailbox, UIDVALIDITY, and UID;
  stale references are refused before a message is changed or moved.
- Sending and moving messages are write tools; permanent deletion is omitted from v1.

## Behavior

- Validate credentials during connection with a minimal authenticated IMAP operation.
- Offer tools to list mailboxes, search messages with bounded result counts, fetch a selected
  message, send a message, reply in-thread, mark read/unread, and move a message.
- Require explicit message identifiers and bounded bodies for mutations; report the remote result
  clearly without claiming success before the provider confirms it.
- Do not retry SMTP submission after an ambiguous delivery result; return the uncertainty to the
  agent so it can ask the owner before trying again.
- Reads are on demand. No background polling is performed.
- If the account cannot authenticate, withhold its tools for that run and show an actionable
  account readiness problem without including the password.

## Success criteria

- A user can connect with an app-specific password and read/search messages.
- Send/reply and mailbox changes work through the host transport with TLS validation.
- Invalid/revoked credentials and transport outages do not prevent other agent tools from running.
- Concurrent accounts remain isolated and no credential leaves its own iCloud account context.

## References

- [Apple iCloud Mail server settings](https://support.apple.com/en-gb/102525)
- [Apple app-specific passwords](https://support.apple.com/en-us/102654)
- [RFC 9051 IMAP4rev2](https://www.rfc-editor.org/rfc/rfc9051.html)
- [RFC 6409 Message Submission](https://www.rfc-editor.org/rfc/rfc6409.html)
