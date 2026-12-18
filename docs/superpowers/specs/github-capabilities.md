# Jian GitHub Capabilities

## Goal

Give Jian agents broad GitHub repository, issue, pull request, review, Actions, and Git data capabilities through the managed GitHub connection. The Gateway must never receive or store a GitHub credential.

## Architecture

Jian Cloud owns the encrypted GitHub grant and makes authenticated requests to GitHub. The Gateway authenticates to Cloud with its existing Cloud delegation or Cloud-link credential, exposes purpose-named tools to the model, validates their inputs, and forwards typed operations. Cloud scopes each operation to the authenticated Gateway and the selected GitHub installation; repository operations must verify the repository belongs to that installation.

Use a compact set of Cloud API routes grouped by domain, rather than one transport route per model tool. The Gateway exposes an allowlisted REST read tool, a separately authorized REST write tool, a bundled PR review-context tool, and local clone/fetch/pull/push/tag tools. This covers capabilities without copying every connector wrapper one-for-one. Cloud-side endpoint and method allowlists remain the security boundary.

## Capability scope

Implement the user-provided capabilities for:

- repository discovery, metadata, branches, commits, comparisons, search, files, trees, blobs, and refs;
- pull request metadata, diffs, changed files, comments, reviews, inline review comments, mergeability metadata, reviewer requests, review dismissal, and merges;
- issues, comments, labels, assignees, locks, and reactions;
- Git data writes for blobs, trees, commits, refs, tags, and file contents;
- Actions workflow runs, jobs, artifact listings, and reruns;
- commit statuses and check reads.

Do not expose arbitrary GitHub HTTP paths or arbitrary GraphQL documents. Expose fixed GraphQL operations for paginated review-thread and thread-comment listing; resolving and unresolving threads; dismissing a review; converting an open PR between draft and ready; and enabling or disabling auto-merge. Verify review and thread IDs belong to the supplied repository and PR before mutation, and check the PR head SHA before enabling auto-merge. Binary workflow artifact/log and user-attachment downloads remain outside this increment. Do not expose Actions secret management as an agent tool; it is a server-managed setup operation. Do not expose Codex-App-only Check Run writes through the user's managed connection. Preserve all existing GitHub MCP/PAT behavior as a separate connection path.

True Git smart-HTTP clone/fetch/push uses a Cloud proxy that streams the Git protocol while keeping GitHub credentials in Cloud. Git Data REST operations (trees, commits, refs, tags) remain separately available and do not replace full Git history semantics.

## Security and behavior

- Bind every connection lookup to the authenticated `gatewayId`.
- Verify the target repository is accessible through the selected installation before repository operations.
- Never return tokens, authorization headers, GitHub secret values, or credential-bearing URLs.
- Reject unlisted operations, endpoints, methods, and hosts in Cloud.
- Apply Gateway source repository scope when a conversation has selected repositories.
- Preserve GitHub pagination and cap pages, request bodies, and response sizes.
- Treat GitHub errors as untrusted provider data and return bounded, normalized error messages.
- Keep operation responses JSON-only unless a dedicated artifact/download path is implemented.

## Verification

Run Gateway typecheck/build and Cloud typecheck/build, plus protocol generation/check if the Gateway API contract changes. Do not run the test suites as part of this implementation unless the user asks for tests or verification.
