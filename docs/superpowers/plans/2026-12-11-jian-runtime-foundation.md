# Jian v2 Runtime Foundation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make persistent agent turns measurable and reduce avoidable input cost through prompt caching and model-aware context budgeting.

**Architecture:** Keep `AgentRuntime` as the loop and `StreamAgentTurn` as the owner of persistence. Add usage accounting and context fitting alongside the runtime, with provider-specific cache encoding and pricing behind the existing model gateway. Use deterministic replay to compare the same workloads before and after, then validate cache hits separately against real providers.

**Tech Stack:** Node 24+, TypeScript, Fastify, PostgreSQL, Drizzle, AI SDK 7, Vitest.

**Spec:** [Jian v2 Runtime Foundation](../specs/2026-12-11-jian-runtime-foundation.md)

## Global Constraints

- Product changes stay inside `apps/jian-gateway`. Use Node 24+, TypeScript, Fastify, PostgreSQL and Vitest. Keep provider-specific code in `platform/llm` and orchestration in `core`. The v1 gateway and the `core-rust` worktree are read-only references.
- Keep the existing HTTP/OpenAPI contract and PostgreSQL schema for this release. Internal usage counters can extend the existing run usage JSON. Keep legacy runs readable.
- Preserve the agent's name, role defaults, owner instructions, and valid tool call/result pairs. Cache stable instructions and context only where the selected provider and connection support it.
- Never put prompt contents, tool payloads or credentials in logs or benchmark output.
- Tests cover observable behavior. Run package-level checks. Commit completed tasks only when the user authorizes commits.

## Review Focus

- A worker completes without reporting usage. The turn must distinguish incomplete counters from zero. Task 2.
- The tariff source lacks a cache-write rate on a turn with cache writes, or the connection is a subscription. Estimated USD must be unknown. Task 2.
- The same agent runs with different tool order or mutable turn data. Compatible cache adapters must keep the reusable prefix stable while preserving the new input. Task 3.
- A file or recent tool result makes the current step too large. Do not silently remove it or make an oversized provider request. Task 4.
- An old client tool result can sit in a later run than its call. Trimming must never leave one side of a replay pair orphaned. Task 4.

---

### Task 1: Establish the replay baseline

**Files**
- Create `apps/jian-gateway/bench/runtime-replay.ts` and `apps/jian-gateway/bench/runtime-fixtures.ts`.
- Modify `apps/jian-gateway/package.json`.
- Test `apps/jian-gateway/tests/core/runtime/runtime-replay.test.ts`.

**Interfaces**
- Produces `replayRuntimeScenario(name: 'long-chat' | 'multi-tool' | 'large-tool-result'): Promise<RuntimeReplayResult>`.
- Result fields are `scenario`, `completed`, `inferenceCalls`, `inputTokens`, `uncachedInputTokens`, `outputTokens`, `cacheReadInputTokens`, `cacheWriteInputTokens`, `elapsedMs`. Token fields are `number | null`. Fixture counters are simulated.

- [ ] Add a test using the deterministic fixture turn. Assert `replayRuntimeScenario('multi-tool')` reports `completed: true` and `inferenceCalls: 3`. Assert both `long-chat` and `large-tool-result` report `completed: true`. The fixture checks the exact final text, “Decision retained” and “25 matching rows”, before setting `completed`. Assert serialized metrics contain none of those strings or the fixture payload marker `PRIVATE_FIXTURE_ROW`.
- [ ] Run `pnpm --filter @jian/jian-gateway test tests/core/runtime/runtime-replay.test.ts`. Expect failure until the runner exists.
- [ ] Drive the existing runtime with a synthetic provider. Increment inference count at the provider boundary, seed a growing transcript for long chat, run two separate tool rounds for multi-tool, and replay a client tool-result payload with 1,000 fixture rows for the large-result case. Use a deterministic estimator over submitted messages for fixture input and output tokens. Capture outcome checks in the fixture, and only emit pass/fail and metrics in CLI JSON. Mark output `measurement: "fixture"`. Add `bench:runtime` using `tsx bench/runtime-replay.ts`.
- [ ] Run the focused test, then `pnpm --filter @jian/jian-gateway bench:runtime`. Expect three JSON results, every outcome passing and no provider connection. Capture this baseline before Task 2.
- [ ] If commits have been authorized, stage these files and commit as `test(gateway): benchmark runtime replay workloads`.

### Task 2: Account for cache and price actual usage

**Files**
- Modify `apps/jian-gateway/src/core/llm/ports.ts`, `apps/jian-gateway/src/core/runtime/agent-runtime.ts` and `apps/jian-gateway/src/core/runtime/ultra-delegation.ts`.
- Modify `apps/jian-gateway/src/platform/llm/provider-model-gateway.ts`, `apps/jian-gateway/src/platform/llm/model-metadata.ts` and `apps/jian-gateway/bench/runtime-replay.ts`.
- Test `apps/jian-gateway/tests/platform/llm/model-metadata.test.ts`, `apps/jian-gateway/tests/platform/llm/provider-usage.test.ts` and extend `apps/jian-gateway/tests/core/llm/ultra-turn.test.ts`.

**Interfaces**
- Consumes the replay result from Task 1.
- Extends `ChatUsage` with internal `cacheWriteInputTokens?: number | null` and `inferenceCalls?: number`. The existing `inputTokens` is inclusive and `cachedInputTokens` is cache-read only.
- `ModelMetadata.estimateCost(provider: ProviderKind, modelId: string, usage: ChatUsage): number | null` keeps its signature. The provider adapter applies account-mode and Fast eligibility before calling it.

- [ ] Add tariff tests using synthetic prices per million tokens of input 2, cache read 0.2, cache write 2.5, output 10. Assert input 1,000 inclusive, read 600, write 100, output 100 costs `0.00197`. Assert `null` for positive cache writes with no write rate, or read plus write greater than total input. Add an adapter test proving an identical subscription usage reports tokens and `costUsd: null`.
- [ ] Extend the Ultra fixture to assert four charged inference calls for the principal and two workers. In a second case omit one worker's usage event and assert that the model still finishes, the aggregate cache-read and write counts are unknown, and the inference attempt is counted. Assert the principal's context size still represents only its latest step.
- [ ] Run `pnpm --filter @jian/jian-gateway test tests/platform/llm tests/core/llm/ultra-turn.test.ts`. Expect the new usage and tariff assertions to fail.
- [ ] Map AI SDK `inputTokenDetails.cacheReadTokens` and `cacheWriteTokens` into internal usage. Price mutually exclusive cold/read/write buckets. Compute cold input as total input minus cache reads and writes when both are known. An unreported bucket necessary for a cache-enabled request leaves pricing unknown. Treat invalid counts as unknown. Count one call per model invocation in the runtime, including worker attempts, independently of usage data. A provider retry inside the SDK is not a separate observed call. Preserve null for incomplete totals and store the aggregate through the existing JSON write. Fall back to legacy usage records on read. Keep the public response schemas unchanged and expose the counters in replay output.
- [ ] Rerun the focused tests and replay. Expect pass. Check fixture costs by hand and ensure subscriptions and Fast requests produce no dollar estimate in the adapter.
- [ ] If authorized, stage the task files and commit as `fix(gateway): account for cache usage and provider tariffs`.

### Task 3: Stabilize prompts and apply caching where supported

**Files**
- Create `apps/jian-gateway/src/platform/llm/prompt-cache.ts`.
- Modify `apps/jian-gateway/src/platform/llm/provider-model-gateway.ts` and `apps/jian-gateway/src/core/runtime/agent-runtime.ts`.
- Test `apps/jian-gateway/tests/platform/llm/prompt-cache.test.ts` and extend `apps/jian-gateway/tests/platform/llm/codex-model.test.ts`.

**Interfaces**
- Produces `prepareCacheablePrompt(input: { provider: ProviderKind; mode: 'api' | 'subscription'; modelId: string; instructions: SystemModelMessage[]; messages: ModelMessage[] }): { instructions: SystemModelMessage[]; messages: ModelMessage[] }` in the platform adapter. SDK message types remain in platform.
- The runtime preserves the agent system message before Ultra guidance. Tool definitions are sorted by name at the provider boundary without changing execution bindings. This task introduces no new requirement in the public request shape.

- [ ] Add wire tests with two successive steps in the same conversation. Assert stable agent identity and stable tool schema order under reordered input. Assert Claude API requests mark the final stable system block and the newest eligible conversation block with a five-minute cache control. Assert changing only the tail does not change the serialized system blocks. Assert third-party compatible requests get no Anthropic or OpenAI cache fields.
- [ ] Capture the Codex subscription request with mocked transport. Assert its existing instructions, tools, reasoning and streaming fields still reach the endpoint and that public API cache fields are absent. Assert the OpenAI public path keeps stable instructions in the initial developer input for GPT-6.2 when the installed SDK provides that wire shape; verify the serialized body rather than SDK options alone.
- [ ] Run `pnpm --filter @jian/jian-gateway test tests/platform/llm`. Expect the newly required Claude cache controls to fail before implementation.
- [ ] Implement provider-specific preparation. Use the Anthropic SDK's five-minute `cacheControl` on stable instructions and the newest eligible block for Claude API streaming turns. Keep existing Claude subscription identity encoding. Keep stable developer input on the public OpenAI path via the Responses adapter, relying on automatic routing for newer models. Preserve Codex subscription encoding until a live test demonstrates support for a different wire shape. Keep optional and changing data out of the stable identity.
- [ ] Rerun provider tests and the replay. With an authorized account, run a synthetic long prompt that meets the provider's minimum and append a second message. Check cache read/write counters for both requests before claiming cache savings. Keep subscription adapters that lack live validation listed as unverified.
- [ ] If authorized, stage the task files and commit as `feat(gateway): stabilize agent prompts for provider caching`.

### Task 4: Budget context before every persistent-turn inference

**Files**
- Create `apps/jian-gateway/src/core/runtime/context-budget.ts`.
- Modify `apps/jian-gateway/bench/runtime-fixtures.ts` and `apps/jian-gateway/bench/runtime-replay.ts` to exercise the persistent-turn budget on the long-chat workload.
- Modify `apps/jian-gateway/src/core/llm/{ports,complete-chat,conversation-ports,stream-agent-turn}.ts`, `apps/jian-gateway/src/core/runtime/agent-runtime.ts`, `apps/jian-gateway/src/platform/llm/{provider-model-gateway,model-metadata}.ts` and `apps/jian-gateway/src/platform/database/postgres-llm-conversation-repository.ts`.
- Test `apps/jian-gateway/tests/core/runtime/context-budget.test.ts` and extend `apps/jian-gateway/tests/core/llm/{stream-agent-turn,ultra-turn}.test.ts`.

**Interfaces**
- Produces `RuntimeModelLimits = Pick<ModelSummary, 'contextWindow' | 'maxOutputTokens'>` and optional `ProviderModelGateway.knownModelLimits(provider: ProviderKind, modelId: string): RuntimeModelLimits | undefined`. `CompleteChat.knownModelLimits` forwards it. Read cached public model metadata only. Missing metadata must not trigger a network request or affect admission in this release.
- `StartedLlmTurn` adds `historyRunLengths: number[]`, counting consecutive historical messages by completed run in `messages`. Update fixtures to return `[]` when they have no history. The repository must return lengths after removing any leading unmatched tool result.
- Produces `fitAgentContext(input: { instructions: ChatMessage[]; history: ChatMessage[][]; current: ChatMessage[]; tools: readonly LlmToolSpec[]; limits: RuntimeModelLimits; requestedOutputTokens?: number }): { messages: ChatMessage[]; maxOutputTokens: number }`. An oversized mandatory input throws `InvalidChatRequestError`.
- `AgentRuntime.run` takes an optional fourth argument `context: { limits: RuntimeModelLimits; historyRunLengths: readonly number[] }`. `StreamAgentTurn` passes it when the selected model has a known context window.

- [ ] Add tests with a known window and fixtures that assert the oldest complete group is removed, latest user input and owner instructions survive, and a cross-run tool pair is retained together or removed together. Assert a newest oversized tool result rejects the next inference while the HTTP turn delivers an intelligible error, rather than admitting an oversized request. Assert that unknown model metadata leaves the existing request and replay behavior intact.
- [ ] Run `pnpm --filter @jian/jian-gateway test tests/core/runtime/context-budget.test.ts tests/core/llm`. Expect the fitting tests to fail before implementation.
- [ ] Implement a pure estimate from UTF-8 bytes divided by four, rounded up per serialized text message or tool definition, plus a 15% input safety margin. Count serialized binary payloads conservatively in the first release. Reserve explicit output or the existing 8,192 default, capped by known output and context limits so at least one input token can fit. Split the repository candidate into runs and merge the boundaries crossed by correlated call/results. Drop complete oldest groups only. Keep system, current turn and in-flight tool exchanges intact. Refit before each model step. Keep the transcript as originally stored. Preserve existing byte and message bounds and fail with the existing error channel when mandatory input does not fit.
- [ ] Run the focused tests with `pnpm --filter @jian/jian-gateway test tests/core/runtime/context-budget.test.ts tests/core/llm`. Expect pass. Add a replay check that the long-chat workload fits a known model window while still returning “Decision retained”. Record before and after fixture counters with the known limits stated.
- [ ] Run `pnpm --filter @jian/jian-gateway typecheck`, `pnpm --filter @jian/jian-gateway build`, `pnpm --filter @jian/jian-gateway test`, `pnpm protocol:check` and `git diff --check`. Expect typecheck/build/protocol/diff to pass and the gateway suite to pass. Report an external PostgreSQL test skip if `TEST_DATABASE_URL` is unavailable.
- [ ] If authorized, stage the task files and commit as `feat(gateway): budget persistent agent context by model`.
