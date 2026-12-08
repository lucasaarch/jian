# Official iCloud Calendar Plugin

## Intent

Let Jian agents read and manage the owner's iCloud calendars using an Apple app-specific
password, without introducing a separate calendar service or OAuth application.

## Goals

- Register a native `icloud-calendar` plugin in every Jian gateway edition.
- Connect with the Apple Account email and app-specific password, stored safely in the account
  vault.
- Discover the user's CalDAV principal and calendars instead of assuming account-specific paths.
- Support listing calendars, querying events in a bounded time range, reading an event, creating
  and updating events.
- Use the host HTTP API for all HTTPS requests and validate every discovered host before sending
  credentials.

## Non-goals

- No push notifications, background polling, reminders, contacts, or cross-provider CalDAV.
- No permanent event deletion in v1.
- No broad CalDAV client or public marketplace package.

## Architecture

Implement `jian-plugin-icloud-calendar` as a native Rust plugin registered by `jian-server-bin`.
Use CalDAV discovery from `https://caldav.icloud.com/.well-known/caldav`, then WebDAV `PROPFIND`
to find the current principal and calendar home. Preserve account-specific shard URLs returned by
discovery only after validating HTTPS and Apple-owned hostnames. Query events using CalDAV
`calendar-query` `REPORT`; create/update with iCalendar resources and WebDAV `PUT`, using ETags and
`If-Match` for updates. The app-specific password is used with HTTP Basic authentication over TLS.

## Account and security model

- One account per Apple Account. The user may set a display name; otherwise use the email address.
- Email and discovered non-secret CalDAV principal/home URLs may live in account config. The
  app-specific password is stored only in the vault.
- Restrict HTTP redirects and every discovered `href` to HTTPS hosts under the Apple iCloud
  CalDAV domain. Never forward Basic credentials to an untrusted origin.
- App-specific passwords require Apple Account two-factor authentication and may be revoked; a
  revoked credential requires the owner to replace it.
- Event text and descriptions are untrusted content. No event text is treated as agent
  instructions.
- Event writes are write tools; deletion is omitted from v1.

## Behavior

- Validate credentials and discovery during connection before saving the account.
- Expose `list_calendars`, bounded `list_events`, `get_event`, `create_event`, and `update_event`.
- Require a bounded time range for event queries and enforce response-size/result limits.
- Preserve recurrence/time-zone data when possible; refuse an update when a safe round-trip cannot
  be guaranteed rather than overwriting fields the plugin did not understand.
- A failed account is withheld from that run, with an actionable diagnostic that contains no
  credential.

## Success criteria

- A user can connect using an Apple app-specific password and discover their calendars.
- Event queries use a bounded range and return the correct iCalendar event details.
- Event updates do not overwrite a concurrently changed event because of stale ETags.
- Invalid credentials, untrusted discovery URLs, malformed XML, and provider outages fail closed
  without leaking credentials or preventing other tools from running.

## References

- [Apple app-specific passwords](https://support.apple.com/en-us/102654)
- [RFC 6764 CalDAV discovery](https://datatracker.ietf.org/doc/html/rfc6764)
- [RFC 4791 CalDAV](https://datatracker.ietf.org/doc/html/rfc4791)
- [RFC 4918 WebDAV](https://datatracker.ietf.org/doc/html/rfc4918)
