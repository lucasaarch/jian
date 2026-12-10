# Jian Gateway v2

## Agent turns

`POST /v1/llm/agents/:id/conversations/stream` starts a saved turn. Use the
ID from the `conversation` event to continue it. The server sends SSE events
for text deltas, tool calls and results, aggregate usage, and the final stop
reason. A finish event means the turn was saved.

The controller handles HTTP and disconnects. `StreamAgentTurn` owns the
saved turn and its status. `AgentRuntime` drives model steps through the LLM
port. Provider messages, authentication, and stream decoding are handled by
platform adapters.

Send `"runtimeTools": ["text_length"]` to enable the built-in Unicode text
counter. Its spec describes how to call it, and the runtime returns its result
to the model before requesting the next step. The `tools` field is for
client-managed tools. A turn uses one tool source. To add a built-in tool,
register its schema and handler together in `core/runtime/runtime-tools.ts`.
The current registry contains deterministic, bounded handlers. I/O tools will
need a cancellation-aware execution adapter.

The history endpoint returns up to 100 recent messages in chronological order,
within a 25 MB response data budget. Pass `?before=<oldest-message-id>` to read
earlier messages. Prompt history uses a separate budget and excludes failed or
interrupted turns.

## Tenant change feed

`GET /v1/events` streams changes for the authenticated tenant. A new feed sends
`ready` with the current cursor. Send the last processed cursor as
`Last-Event-ID` to replay missed changes before `ready`. An invalid, expired, or
future cursor produces `reset` at the current cursor so the client can refresh
its data. Each change identifies a resource and action without exposing its
contents. PostgreSQL retains the latest 1,024 changes per tenant.

`GET /v1/catalog` returns up to 200 agent and provider summaries each, with
exact totals from a single database snapshot. The client can preload the
catalog without requesting records such as agent instructions or history.

## Resource limits and diagnostics

- Each gateway process admits up to eight concurrent LLM requests before it
  reads their bodies. Saturated requests receive HTTP 429. One saved run can
  be active in a conversation at a time. A stale run lease is recovered on the
  next turn.
- A streamed LLM request has a two-minute deadline. Socket close, shutdown, or
  timeout propagates cancellation to the provider and closes the saved run.
  SSE waits for the socket to drain before pulling the next event. Shutdown
  closes remaining HTTP sockets after a five-second grace period.
- The runtime makes at most four model calls and accepts up to 16 tool calls
  per step. Each provider response has an 8 MiB decoded body cap, and each
  model step has a 1 MB emitted event budget. The history budget is applied
  inside PostgreSQL before attachment contents are transferred to Node.
- Per-account model lists are cached for up to four hours with at most 64
  entries. The metadata catalog keeps one snapshot and one in-flight fetch.
  Codex device sign-in holds up to 64 pending or recently completed records.
  Challenges expire after 15 minutes and final statuses are retained for five.
- The periodic gateway performance log reports RSS, JavaScript heap,
  external memory, ArrayBuffers, and event loop delay. Watch the post-load
  trend across repeated workloads. RSS can stay elevated after the heap
  shrinks, so compare the heap and buffer series as well.

Run the package suite with `pnpm --filter @jian/jian-gateway test`. The local
integration fixture exercises the HTTP server, Postgres, and model adapter
using a simulated provider. It checks the tool round trip, history replay,
large SSE deltas, concurrent turns, and cancellation.

### Repeat the streaming memory test

From the repository root, build the gateway and run the local load harness.
The optional argument is the measured duration in seconds after a 20-second
warmup. The default is 300.

```sh
pnpm --filter @jian/jian-gateway build
node apps/jian-gateway/tests/load/stream-memory.mjs 300
```

The harness starts a separate gateway process with temporary embedded
PostgreSQL and a simulated provider bound to loopback. Eight clients mix
stateless streams, persisted turns, slow reads, and disconnects after text
starts. Samples come from the gateway process. The NDJSON output includes
ordinary samples, samples after explicit GC, upstream cancellations, and
saved run statuses. Compare samples with the same GC setting. After the load,
the harness checks client cancellations against upstream disconnects and
saved turn statuses, then removes the temporary database.
