---
name: product-writing
description: Write and edit user-facing English for Jian V2, including product UI, gateway messages, built-in skills, and release notes.
---

# Jian product writing

Write for the person using Jian. State concrete facts and actions in direct, natural English. Use the
terms and labels already established in the product. Keep the reader's context in mind and remove
filler, repeated conclusions, canned introductions, inflated claims, and unsupported assertions.

## Keep the source true

Preserve every supported behavior, constraint, number, date, version, URL, command, path, and user
action. Do not infer functionality, promise future work, or broaden a claim. If a necessary fact is
unclear, retain the narrow supported wording or ask for clarification. Keep code, identifiers,
commands, and link targets unchanged unless the task explicitly changes them.

## Match the surface

Use concise sentences and vary their length where it helps readability. Prefer familiar words and
specific verbs. Keep technical details when they help someone use, configure, or understand Jian.
Use sentence case for headings and the interface's existing terms. Avoid decorative emphasis and
labels that repeat the text around them.

For release notes, follow the `release-notes` skill. For UI and gateway messages, explain the
observable result in the words a Jian user needs. Keep error messages useful and actionable without
revealing secrets or internal implementation details.

## Review

Read the final text in context. Check that it sounds appropriate for its surface, preserves all
supported facts and required actions, and stays within the current products, `apps/jian` and
`apps/jian-gateway`.
