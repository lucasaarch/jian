import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import type { ChatMessage, ChatUsage, LlmToolSpec } from '../llm/ports.js';
import type { RuntimeToolCall } from '../runtime/run-progress.js';
import { toolInputSchema } from '../runtime/runtime-tools.js';
import { approvalPrompt, evaluateAction } from './policy.js';
import type {
  AutonomyStore,
  ControlRequest,
  ControlWorker,
  Objective,
  TurnScope,
} from './store.js';

const text = z.string().trim().min(1).max(4000);
const note = z.strictObject({ note: text });
const commands = {
  ask_user: [
    z.strictObject({
      question: text,
      options: z.array(z.string().trim().min(1).max(500)).max(12).optional(),
    }),
    'Ask the owner a question and wait for their answer. They may also enter free text.',
  ],
  set_session_objective: [
    z.strictObject({ text }),
    'Set a persistent objective when the owner requests sustained work until a goal is met.',
  ],
  complete_session_objective: [
    note,
    'Mark the active objective complete with evidence of success.',
  ],
  block_session_objective: [
    note,
    'Stop automatic work when the objective needs outside input. Explain what is missing.',
  ],
  cancel_session_objective: [note, 'Cancel an objective at the owner’s request.'],
  spawn_subagent: [
    z.strictObject({ brief: text }),
    'Start an independent worker with tools on this workspace. Give it a self-contained brief. Returns the worker ID immediately.',
  ],
  wait_subagent: [z.strictObject({ id: z.uuid() }), 'Wait for a worker and retrieve its result.'],
  list_subagents: [z.strictObject({}), 'List the workers and results for this turn.'],
  cancel_subagent: [z.strictObject({ id: z.uuid() }), 'Cancel one active worker.'],
} as const;
type Command = keyof typeof commands;
type RunWorker = (
  worker: ControlWorker,
  signal: AbortSignal,
  report: (usage: ChatUsage) => void,
) => Promise<string>;
type Task = {
  controller: AbortController;
  result: Promise<ControlWorker>;
  usage?: ChatUsage;
  collected: boolean;
};

export function objectiveCommand(input: ChatMessage['content'] | undefined) {
  const value = (
    typeof input === 'string' ? input : input?.find((p) => p.type === 'text')?.text
  )?.trim();
  if (!value) return;
  if (/^\/(?:objective done|done)$/i.test(value)) return { status: 'completed' as const };
  if (/^\/(?:objective cancel|cancel objective)$/i.test(value))
    return { status: 'cancelled' as const };
  const goal = /^\/objective(?:\s+|:)\s*(.+)$/is.exec(value)?.[1]?.trim();
  if (goal && goal.length <= 4000) return { status: 'active' as const, text: goal };
}

export function autonomySpecs(worker: boolean): LlmToolSpec[] {
  return Object.entries(commands)
    .filter(([name]) => !worker || name === 'ask_user')
    .map(([name, [schema, description]]) => ({
      name,
      description,
      inputSchema: toolInputSchema(schema),
    }));
}

export class ControlledTurn {
  objective: Objective | null = null;
  private readonly tasks = new Map<string, Task>();
  private readonly stop = new AbortController();
  readonly signal: AbortSignal;
  private monitor?: ReturnType<typeof setInterval>;
  private checking = false;
  constructor(
    readonly store: AutonomyStore,
    readonly scope: TurnScope,
    signal: AbortSignal | undefined,
    readonly workerId?: string,
  ) {
    this.signal = signal ? AbortSignal.any([signal, this.stop.signal]) : this.stop.signal;
  }

  async start() {
    const state = await this.store.readTurn(this.scope);
    if (state.runId !== this.scope.runId) throw new Error('The turn is no longer active.');
    if (!this.workerId) {
      this.monitor = setInterval(() => {
        if (this.checking) return;
        this.checking = true;
        void this.store
          .heartbeat(this.scope)
          .then((active) => {
            if (!active) this.stop.abort();
          })
          .catch(() => this.stop.abort())
          .finally(() => {
            this.checking = false;
          });
      }, 30_000);
      this.monitor.unref();
    }
    this.objective = state.objective;
    return state.objective;
  }

  async close() {
    clearInterval(this.monitor);
    this.stop.abort();
    await Promise.allSettled([...this.tasks.values()].map((t) => t.result));
  }

  private id(call: RuntimeToolCall, step: number) {
    // A replay of a waiting call must address the same decision. Model call IDs can repeat between steps.
    const hash = createHash('sha256')
      .update(
        JSON.stringify([
          this.scope.runId,
          this.workerId,
          step,
          call.toolCallId,
          call.toolName,
          call.input,
        ]),
      )
      .digest('hex');
    return [
      hash.slice(0, 8),
      hash.slice(8, 12),
      `4${hash.slice(13, 16)}`,
      `8${hash.slice(17, 20)}`,
      hash.slice(20, 32),
    ].join('-');
  }

  private async wait(request: ControlRequest) {
    for (;;) {
      this.signal.throwIfAborted();
      const response = await this.store.request(this.scope, {
        ...request,
        workerId: this.workerId,
      });
      if (response !== null) return response;
      await sleep(500, undefined, { signal: this.signal });
    }
  }

  async authorize(
    call: RuntimeToolCall,
    step: number,
    checkpoint: () => Promise<void>,
    unattended = false,
  ) {
    const current = await this.store.readTurn(this.scope);
    if (current.runId !== this.scope.runId) throw new Error('The turn is no longer active.');
    const id = this.id(call, step);
    const policy = evaluateAction(unattended ? 'auto' : current.protection, call);
    if (unattended && policy !== 'allow') return 'This action needs an interactive owner turn.';
    if (policy === 'deny') return 'Auto protection refused this action. Explain the risk and stop.';
    const prior = await this.store.approvalDecision(this.scope, id);
    if (prior === 'denied') return 'The owner denied this action. Do not retry it.';
    if ((policy === 'review' && !prior) || prior === 'pending') {
      await checkpoint();
      const response = await this.wait({
        id,
        kind: 'approval',
        prompt: approvalPrompt(call).slice(0, 4000),
        options: [],
      });
      if (response !== 'approved')
        return 'The owner denied this action. Do not retry or work around the refusal.';
    }
    this.signal.throwIfAborted();
    return undefined;
  }

  async execute(
    call: RuntimeToolCall,
    step: number,
    run: RunWorker,
  ): Promise<Record<string, unknown>> {
    const name = call.toolName as Command;
    const parsed = commands[name][0].safeParse(call.input);
    if (!parsed.success) return { error: `Invalid arguments for ${name}. Check the tool schema.` };
    const data = parsed.data;
    if ('question' in data) {
      const answer = await this.wait({
        id: this.id(call, step),
        kind: 'question',
        prompt: data.question,
        options: data.options ?? [],
      });
      return { answer };
    }
    if (this.workerId) return { error: 'Only a principal agent can manage workers or objectives.' };
    if ('text' in data || 'note' in data) {
      const status: Objective['status'] =
        name === 'set_session_objective'
          ? 'active'
          : name === 'complete_session_objective'
            ? 'completed'
            : name === 'cancel_session_objective'
              ? 'cancelled'
              : 'blocked';
      const current = await this.store.readTurn(this.scope);
      if (status !== 'active' && current.objective?.status !== 'active')
        return { error: 'There is no active objective.' };
      if (status === 'active' && current.objective?.status === 'active')
        return { error: 'Finish the current objective before replacing it.' };
      try {
        this.objective = await this.store.setRunObjective(
          this.scope,
          { action: 'objective', status, ...data },
          this.objective,
        );
        return { objective: this.objective };
      } catch {
        return { error: 'The objective changed. Review the current goal before continuing.' };
      }
    }
    if ('brief' in data) {
      if (this.tasks.size >= 12 || [...this.tasks.values()].filter((t) => !t.collected).length >= 4)
        return {
          error:
            'Wait for a worker before delegating more work. Up to four concurrent workers and twelve per turn.',
        };
      const id = this.id(call, step);
      const worker = await this.store.worker(this.scope, {
        id,
        brief: data.brief,
        status: 'running',
      });
      const controller = new AbortController();
      const task: Task = { controller, result: Promise.resolve(worker), collected: false };
      this.tasks.set(id, task);
      task.result = this.runWorker(worker, task, run);
      // A storage failure will be propagated at the join point, even if it happened before wait_subagent.
      void task.result.catch(() => {});
      return { id, status: worker.status };
    }
    if ('id' in data) {
      const task = this.tasks.get(data.id);
      if (!task) return { error: 'No such worker in this turn.' };
      if (name === 'cancel_subagent') task.controller.abort();
      const worker = await task.result;
      task.collected = true;
      return { worker };
    }
    return { workers: (await this.store.readTurn(this.scope)).workers };
  }

  private async runWorker(worker: ControlWorker, task: Task, run: RunWorker) {
    if (worker.status !== 'running') return worker;
    const signal = AbortSignal.any([task.controller.signal, this.signal]);
    let checking = false;
    const timer = setInterval(() => {
      if (checking) return;
      checking = true;
      void this.store
        .readTurn(this.scope)
        .then((state) => {
          if (
            state.runId !== this.scope.runId ||
            state.workers.find((w) => w.id === worker.id)?.status !== 'running'
          )
            task.controller.abort();
        })
        .catch(() => task.controller.abort())
        .finally(() => {
          checking = false;
        });
    }, 500);
    let result: ControlWorker;
    try {
      const output = await run(worker, signal, (value) => {
        task.usage = value;
      });
      signal.throwIfAborted();
      result = { ...worker, status: 'completed', result: output.slice(0, 20000) };
    } catch {
      result = { ...worker, status: signal.aborted ? 'cancelled' : 'failed' };
    } finally {
      clearInterval(timer);
    }
    return this.store.worker(this.scope, result);
  }

  async join() {
    const pending = [...this.tasks.values()].filter((t) => !t.collected);
    const results = await Promise.all(pending.map((task) => task.result));
    for (const task of pending) task.collected = true;
    return results;
  }

  takeUsage() {
    const costs: ChatUsage[] = [];
    for (const task of this.tasks.values()) {
      if (task.collected && task.usage) {
        costs.push(task.usage);
        task.usage = undefined;
      }
    }
    return costs;
  }
}
