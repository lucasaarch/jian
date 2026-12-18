# GitHub Cloud Tools Implementation Plan

> **For agentic workers:** Implement the tasks in order. Keep the checked-in spec and this plan aligned as capability boundaries change.

**Goal:** Expose broad, safe GitHub capabilities through Jian Cloud without handing GitHub credentials to the Gateway.

**Architecture:** Cloud owns and uses the GitHub grant. Gateway exposes purpose-named tools and sends typed operations to Cloud. Cloud validates installation/repository scope and allows only documented operations.

**Tech Stack:** TypeScript, Fastify, Zod, Drizzle, Jian Gateway runtime tools, generated `@jian/protocol` client.

**Spec:** `docs/superpowers/specs/github-capabilities.md`

## Global Constraints

- Preserve user working changes in both repositories.
- GitHub tokens remain encrypted and used only by Jian Cloud.
- Scope Cloud connection reads and writes by authenticated `gatewayId`.
- Do not expose arbitrary GitHub paths, arbitrary GraphQL documents, secrets, or Codex-App-only Check Run writes.
- Keep Gateway tool write operations behind the existing authorization behavior.
- Generate Gateway protocol output when exported Gateway HTTP contracts change.

## Review Focus

- A connection ID from another Gateway must fail before any GitHub request.
- A repository outside the selected installation must not be readable or writable.
- Invalid, unlisted, or credential-bearing endpoints must be rejected in Cloud.
- Large or paginated responses must remain bounded and must not be silently truncated as complete results.
- Write retries and GitHub error responses must not produce duplicate or misreported side effects.

---

### Task 1: Cloud GitHub request boundary

**Files:**
- Modify: `../jian-cloud/src/plugins/github/github-api-client.ts`
- Modify: `../jian-cloud/src/plugins/github/github-connection-service.ts`
- Modify: `../jian-cloud/src/plugins/github/github-http-schemas.ts`
- Modify: `../jian-cloud/src/plugins/github/github-routes.ts`

**Produces:** `POST /v1/plugins/github/connections/:id/operations` accepts `{ method, path, query?, body?, accept? }`. Cloud validates endpoint/method and pagination against an allowlist before any GitHub request, verifies repository membership in the selected installation, refreshes grants inside Cloud, and returns bounded JSON without credentials.

- [x] Add bounded GitHub API request support to the Cloud client, with redirects disabled and safe provider error mapping.
- [x] Add the Cloud route and schema for the typed operation envelope.
- [x] Bind operation execution and repository access to the authenticated Gateway and selected connection.
- [x] Run Cloud typecheck and build.

### Task 2: Gateway GitHub Cloud transport

**Files:**
- Modify: `apps/jian-gateway/src/features/cloud/protocol.ts`
- Modify: `apps/jian-gateway/src/features/cloud/cloud.ts`
- Modify: `apps/jian-gateway/src/http/handlers/cloud.ts`
- Modify: `apps/jian-gateway/src/routes.ts`

**Produces:** `POST /v1/cloud/plugins/github/connections/:id/operations` forwards the validated REST request using the existing delegation/link credential. No GitHub token is accepted or returned by the Gateway contract.

- [x] Add input/output schemas and Cloud request wrapper for GitHub operations.
- [x] Add the authenticated Gateway route to forward operation requests to Cloud.
- [x] Run protocol generation/check if the exported Gateway contract changes.
- [x] Run Gateway typecheck and build.

### Task 3: Purpose-named GitHub tools

**Files:**
- Create: `apps/jian-gateway/src/features/cloud/github-tools.ts`
- Modify: `apps/jian-gateway/src/features/cloud/tools.ts`
- Modify: `apps/jian-gateway/src/features/runtime/catalog.ts`

**Produces:** Model tools covering repository reads, bundled PR review context, issue/PR writes, Git data, and Actions operations. Local Gateways also expose clone, fetch, pull, branch push, and tag push through Cloud's Git proxy. Tool inputs are strict and bounded. Mutations require Gateway authorization and selected-repository scope is enforced.

- [x] Add tool definitions and map each supported capability to an allowlisted Cloud operation.
- [x] Add source-repository checks before forwarding repository operations.
- [x] Exclude Actions secret writes and Codex-App-only Check Run mutations.
- [x] Run Gateway typecheck and build.

### Task 4: Git transport and capability documentation

**Files:**
- Modify: `../jian-cloud/src/plugins/github/github-git-proxy.ts`
- Modify: `../jian-cloud/src/plugins/github/github-routes.ts`
- Create or modify: Cloud and Gateway GitHub integration documentation.

**Produces:** Clone/fetch/push support through Cloud Git smart-HTTP routes, with the Gateway authenticating to Cloud and GitHub credentials staying in Cloud. Git Data REST tools cover blobs, trees, commits, refs, tags, and contents; the proxy covers normal Git history and push semantics.

- [x] Confirm Node and Fastify support streaming request and response bodies within the configured body and timeout limits.
- [x] Add Git smart-HTTP proxy routes with Gateway and installation/repository authorization.
- [x] Add clone/fetch/pull/push/tag tool interfaces and document their distinction from Git Data REST operations.
- [x] Run both package typechecks/builds and protocol check.

### Task 5: Fixed GraphQL pull request operations

**Files:**
- Modify: `../jian-cloud/src/plugins/github/github-api-client.ts`
- Modify: Cloud GitHub operation schema, connection service, and routes.
- Modify: Gateway Cloud protocol, handlers, route, and tool catalog.

**Produces:** Fixed, typed GraphQL operations for review threads, review dismissal, PR draft/ready transitions, and auto-merge. The Gateway cannot submit arbitrary GraphQL documents; Cloud checks installation access and verifies the target review/thread belongs to the supplied PR.

- [x] Add paginated review-thread and thread-comment listing plus scoped resolve/unresolve mutations.
- [x] Add scoped review dismissal and draft/ready/auto-merge operations.
- [x] Add Gateway model tools and strict input contracts; require authorization for mutations.
- [x] Regenerate/check the exported Gateway protocol and run Gateway and Cloud typecheck/build.

## Outcome

Implemented on local feature branches in both repositories. Gateway and Cloud typechecks/builds, targeted Biome checks, and `pnpm protocol:check` pass. The Cloud package requests Node 26; this machine ran Node 24.21.0, so pnpm printed an engine warning while the checks still completed successfully. No test suites were run. Independent reviews found and drove fixes for repository scoping, Git ref names, response size handling, Cloud-token host scoping, Git configuration overrides, and the review node ID required by dismissal. Fixed GraphQL operations now cover paginated review threads and comments, review dismissal, draft/ready transitions, and auto-merge; binary downloads remain outside this increment.
