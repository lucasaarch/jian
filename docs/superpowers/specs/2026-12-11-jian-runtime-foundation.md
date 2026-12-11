# Jian v2 Runtime Foundation

The Jian gateway should be judged by the cost and latency of completing a task at acceptable quality. This release establishes usage measurement, stable prompts and a model-aware input budget for persistent agent conversations. Each change can ship independently within that release.

## Requirements

- Product changes stay inside `apps/jian-gateway`. Use Node 24+, TypeScript, Fastify, PostgreSQL and Vitest. Keep provider-specific code in `platform/llm` and orchestration in `core`. The v1 gateway and the `core-rust` worktree are read-only references.
- Keep the existing HTTP/OpenAPI contract and PostgreSQL schema for this release. Internal usage counters can extend the existing run usage JSON. Keep legacy runs readable.
- Preserve the agent's name, role defaults, owner instructions, and valid tool call/result pairs. Cache stable instructions and context only where the selected provider and connection support it.
- Measure cold input, cache reads, cache writes, output, inference calls and latency. Include Ultra workers in total turn usage. Distinguish unreported usage from zero. A dollar value is an estimate for supported API tariffs. Subscription use is reported in tokens. Never put prompt contents, tool payloads or credentials in logs or benchmark output.
- Use token estimates for input budgeting when model metadata provides a context window. Reserve the effective maximum output. Drop oldest complete history groups when needed and reject an oversized current input before calling the provider. When model limits are unavailable, retain the current byte and message safeguards. The prompt budget never changes the transcript stored in PostgreSQL.
- Benchmark three workloads: a repeated long chat, a task with several tool calls and a tool that returns a large fixture. Report the outcome alongside usage and latency. Start with deterministic fixtures. Collect live cache evidence separately using authorized accounts and synthetic prompts.

## Later releases

1. **Context checkpoints and durable runs.** Retain decisions and unresolved work in versioned checkpoints while keeping the full transcript. Add interruption and resumption with persisted tool-call state. Prove that a resumed call with external effects is never replayed blindly. Reuse the v2 budget and usage accounting.
2. **Tool discovery and MCP.** Add a tenant-scoped tool registry, narrow initial exposure and discovery on demand. Use native deferral where supported and a Jian discovery tool elsewhere. Keep schemas and usage examples discoverable, log tool outcomes, and charge inference using the same accounting. Reuse v1 MCP integration behavior and compare the Rust deferral and capability rules.
3. **Programmatic calls.** Chain approved MCP calls in an isolated executor and return bounded results or artifact references. Enforce capability checks at the execution boundary and scope artifacts and credentials to the run. Evaluate this with the same large-result workload. Review the executor and permission model before implementation.

The existing Ultra delegation policy can be revised alongside durable run and concurrency policy. This release measures its cost and preserves existing behavior. Channels and UI changes are outside the release.

## References

- V1 cache placement, context budget and discovery fallback in `apps/gateway/src/agent/cache.ts`, `apps/gateway/src/context/budget.ts` and `apps/gateway/src/agent/deferred-fallback.ts`.
- Rust stable prompt, context builder and pause/resume in `.worktrees/core-rust/crates/jian-runtime/src/prompt.rs`, `context.rs` and `run/looping.rs`.
- [OpenAI Prompt Caching](https://developers.openai.com/api/docs/guides/prompt-caching)
- [Claude Prompt Caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching)
- [Anthropic Advanced Tool Use](https://www.anthropic.com/research/advanced-tool-use)
- [Anthropic Code Execution with MCP](https://www.anthropic.com/research/code-execution-with-mcp)
