/** Agent-owned objectives and structured delegation shown in the conversation toolbar. */
import { z } from 'zod';
import { db } from '#gateway/database/default.js';
import { defineTool } from '#gateway/features/runtime/tools.js';
import { readObjective, readWorkers } from './control.js';
import { closeObjective, resumeObjective, setObjective } from './objectives.js';
import { cancelWorker, createWorkers, summarizeWorker, waitForWorkers } from './workers.js';

const brief = z.string().trim().min(1).max(4000);
const workerId = z.strictObject({ id: z.uuid() });
const note = z.strictObject({ note: brief });

export const autonomyTools = [
  defineTool(
    'read_session_objective',
    'Read the current conversation objective and its status.',
    z.strictObject({}),
    false,
    async (context) => ({ objective: await readObjective(db, context) }),
  ),
  defineTool(
    'set_session_objective',
    'Start a bounded objective for sustained work requested by the user. Skip routine replies.',
    z.strictObject({ text: brief }),
    true,
    (context, { text }) => setObjective(context, text),
  ),
  defineTool(
    'complete_session_objective',
    'Complete the active objective and record what was verified.',
    note,
    false,
    (context, { note }) => closeObjective(context, 'completed', note),
  ),
  defineTool(
    'block_session_objective',
    'Pause automatic work and record the missing prerequisite.',
    note,
    false,
    (context, { note }) => closeObjective(context, 'blocked', note),
  ),
  defineTool(
    'resume_session_objective',
    'Resume a blocked objective when the user asks to continue.',
    z.strictObject({}),
    true,
    (context) => resumeObjective(context),
  ),
  defineTool(
    'cancel_session_objective',
    'Cancel the active objective when the user withdraws the task.',
    note,
    true,
    (context, { note }) => closeObjective(context, 'cancelled', note),
  ),
  defineTool(
    'spawn_subagent',
    'Start an independent analysis. Include the evidence, relevant paths, and expected result in the brief. The worker can inspect selected files.',
    z.strictObject({ brief }),
    true,
    (context, input) => createWorkers(context, [input.brief]),
  ),
  defineTool(
    'list_subagents',
    'List the workers started in this turn.',
    z.strictObject({}),
    false,
    async (context) => ({ workers: (await readWorkers(db, context.runId)).map(summarizeWorker) }),
  ),
  defineTool(
    'wait_subagent',
    'Wait for a worker in this turn and collect its findings.',
    workerId,
    false,
    (context, { id }) => waitForWorkers(context, [id]),
  ),
  defineTool(
    'cancel_subagent',
    'Stop a worker whose analysis is no longer needed.',
    workerId,
    false,
    async (context, { id }) => ({ cancelled: await cancelWorker(context, id) }),
  ),
  defineTool(
    'delegate_analysis',
    'Analyze up to three independent briefs in parallel and collect findings. Each worker receives only its own brief.',
    z.strictObject({
      tasks: z
        .array(brief)
        .min(1)
        .max(3)
        .refine((items) => new Set(items).size === items.length),
    }),
    true,
    async (context, { tasks }) => {
      const started = await createWorkers(context, tasks);
      if (!started.workers) return started;
      return waitForWorkers(
        context,
        started.workers.map(({ id }) => id),
      );
    },
  ),
];
