import { newQuickJSAsyncWASMModule } from 'quickjs-emscripten';
import type {
  McpProgram,
  McpProgramExecutor,
  McpProgramOutcome,
} from '#gateway/core/runtime/mcp-program.js';
import type { ToolCatalogSession } from '#gateway/core/runtime/tool-catalog.js';

const MEMORY_BYTES = 24 * 1024 * 1024;
const STACK_BYTES = 512 * 1024;
const INTERMEDIATE_BYTES = 256 * 1024;
const ARGUMENT_BYTES = 32 * 1024;
const OUTPUT_BYTES = 8_000;
const MAX_CALLS = 8;
const COMPUTE_MS = 200;
const PROGRAM_MS = 20_000;

function exceeds(text: string, maxBytes: number) {
  return text.length > maxBytes || Buffer.byteLength(text) > maxBytes;
}

function executionError(error: string, attempted: Set<string>): McpProgramOutcome {
  return {
    output: attempted.size
      ? {
          error,
          attemptedTools: [...attempted],
          guidance: 'Verify earlier actions before retrying them.',
        }
      : { error },
    isError: true,
    ...(attempted.size ? { affectedTools: [...attempted] } : {}),
  };
}

export class QuickJsMcpProgram implements McpProgramExecutor {
  async execute(
    program: McpProgram,
    catalog: ToolCatalogSession,
    abortSignal?: AbortSignal,
  ): Promise<McpProgramOutcome> {
    abortSignal?.throwIfAborted();
    const available = new Set((await catalog.list()).map(({ id }) => id));
    const allowed = new Set(program.tools);
    const attempted = new Set<string>();
    if (program.tools.some((id) => !available.has(id)))
      return executionError('A declared tool is not available in this catalog.', attempted);
    const deadline = AbortSignal.timeout(PROGRAM_MS);
    const signal = abortSignal ? AbortSignal.any([deadline, abortSignal]) : deadline;
    const wasm = await newQuickJSAsyncWASMModule().catch(() => undefined);
    if (!wasm) return executionError('The tool program executor is unavailable.', attempted);
    signal.throwIfAborted();
    const runtime = wasm.newRuntime();
    runtime.setMemoryLimit(MEMORY_BYTES);
    runtime.setMaxStackSize(STACK_BYTES);
    let computeUntil = performance.now() + COMPUTE_MS;
    runtime.setInterruptHandler(() => signal.aborted || performance.now() >= computeUntil);

    const vm = runtime.newContext();
    let calls = 0;
    let unsafe = false;
    try {
      const bridge = vm.newAsyncifiedFunction('invokeMcp', async (idHandle, argumentsHandle) => {
        const fail = () => vm.newString('{"ok":false}');
        if (
          !idHandle ||
          !argumentsHandle ||
          vm.typeof(idHandle) !== 'string' ||
          vm.typeof(argumentsHandle) !== 'string'
        )
          return fail();
        const id = vm.getString(idHandle);
        const raw = vm.getString(argumentsHandle);
        if (
          signal.aborted ||
          unsafe ||
          calls >= MAX_CALLS ||
          !allowed.has(id) ||
          exceeds(raw, ARGUMENT_BYTES)
        )
          return fail();
        let args: unknown;
        try {
          args = JSON.parse(raw);
        } catch {
          return fail();
        }
        if (!args || typeof args !== 'object' || Array.isArray(args)) return fail();
        calls++;
        attempted.add(id);
        const remainingCompute = computeUntil - performance.now();
        if (remainingCompute <= 0) return fail();
        try {
          const result = await catalog.invoke(id, args as Record<string, unknown>, {
            mode: 'program',
            signal,
          });
          if (result.uncertain) unsafe = true;
          if (result.isError || signal.aborted) return fail();
          const value = result.output;
          if (!value || typeof value !== 'object' || !('data' in value)) return fail();
          const serialized = JSON.stringify({ ok: true, value: value.data });
          if (exceeds(serialized, INTERMEDIATE_BYTES)) return fail();
          return vm.newString(serialized);
        } catch {
          unsafe = true;
          return fail();
        } finally {
          computeUntil = performance.now() + remainingCompute;
        }
      });
      vm.setProp(vm.global, '__jianInvokeMcp', bridge);
      bridge.dispose();
      const result = await vm.evalCodeAsync(
        `
        (() => {
          const invoke = globalThis.__jianInvokeMcp;
          delete globalThis.__jianInvokeMcp;
          const encode = JSON.stringify.bind(JSON);
          const decode = JSON.parse.bind(JSON);
          const mcp = Object.freeze({
            call(id, args = {}) {
              const answer = decode(invoke(id, encode(args)));
              if (!answer.ok) throw new Error("Tool call failed or exceeded its limits.");
              return answer.value;
            }
          });
          const value = (() => {
            "use strict";
            ${program.code}\n
          })();
          if (value && typeof value.then === "function") throw new Error("Return JSON synchronously.");
          return encode(value ?? null);
        })()
      `,
        'mcp-program.js',
      );
      if (result.error) {
        result.error.dispose();
        abortSignal?.throwIfAborted();
        return executionError(
          'The tool program failed or exceeded its execution limits.',
          attempted,
        );
      }
      try {
        abortSignal?.throwIfAborted();
        if (unsafe || signal.aborted || vm.typeof(result.value) !== 'string')
          return executionError(
            'The tool program did not produce a confirmed JSON result.',
            attempted,
          );
        const json = vm.getString(result.value);
        if (exceeds(json, OUTPUT_BYTES))
          return executionError(
            'The tool program returned too much data. Return a compact result.',
            attempted,
          );
        return { output: { result: JSON.parse(json) as unknown } };
      } finally {
        result.value.dispose();
      }
    } catch {
      abortSignal?.throwIfAborted();
      return executionError('The tool program could not be completed.', attempted);
    } finally {
      vm.dispose();
      runtime.dispose();
    }
  }
}
