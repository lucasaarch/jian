import { z } from 'zod';
import type { ConversationScope } from '#gateway/core/llm/conversation-ports.js';
import { reasoningEfforts } from '#gateway/core/llm/ports.js';
import { chatProviderKinds } from '#gateway/core/providers/provider.js';

export const protectionSchema = z.enum(['auto', 'full']);
const objectiveStatusSchema = z.enum(['active', 'blocked', 'completed', 'cancelled']);
export const objectiveSchema = z.object({
  text: z.string().min(1).max(4_000),
  status: objectiveStatusSchema,
  note: z.string().max(4_000).optional(),
  continuations: z.number().int().min(0).max(25),
});
export const controlRequestSchema = z.object({
  id: z.uuid(),
  kind: z.enum(['question', 'approval']),
  prompt: z.string().min(1).max(4_000),
  options: z.array(z.string().min(1).max(500)).max(12),
  workerId: z.uuid().optional(),
});
export const controlWorkerSchema = z.object({
  id: z.uuid(),
  brief: z.string().min(1).max(4_000),
  status: z.enum(['running', 'completed', 'cancelled', 'failed']),
  result: z.string().max(20_000).optional(),
});
export const controlSteeringSchema = z.object({
  id: z.uuid(),
  text: z.string().min(1).max(4_000),
});
export const channelModelSchema = z.strictObject({
  provider: z.enum(chatProviderKinds),
  accountId: z.uuid(),
  modelId: z.string().trim().min(1).max(200),
  reasoningEffort: z.enum(reasoningEfforts).optional(),
  fast: z.boolean().optional(),
});
export const conversationControlSchema = z.object({
  protection: protectionSchema,
  channelModel: channelModelSchema.optional(),
  objective: objectiveSchema.nullable(),
  runId: z.uuid().nullable(),
  requests: z.array(controlRequestSchema),
  workers: z.array(controlWorkerSchema),
  steering: z.array(controlSteeringSchema),
});
export const controlActionSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('channel-model'), model: channelModelSchema.nullable() }),
  z.strictObject({ action: z.literal('protection'), mode: protectionSchema }),
  z.strictObject({
    action: z.literal('answer'),
    id: z.uuid(),
    answer: z.string().trim().min(1).max(4_000),
  }),
  z.strictObject({ action: z.literal('approve'), id: z.uuid(), approved: z.boolean() }),
  z.strictObject({
    action: z.literal('steer'),
    runId: z.uuid(),
    id: z.uuid(),
    text: z.string().trim().min(1).max(4_000),
  }),
  z.strictObject({ action: z.literal('cancel-worker'), id: z.uuid() }),
]);

export type Scope = ConversationScope;
export type TurnScope = Scope & { runId: string; attemptId: string };
export type Protection = z.infer<typeof protectionSchema>;
export type Objective = z.infer<typeof objectiveSchema>;
export type ObjectiveChange =
  | { status: 'active'; text: string }
  | { status: Exclude<Objective['status'], 'active'>; note: string };
export type ControlRequest = z.infer<typeof controlRequestSchema>;
export type ControlWorker = z.infer<typeof controlWorkerSchema>;
export type ControlSteering = z.infer<typeof controlSteeringSchema>;
export type Control = z.infer<typeof conversationControlSchema>;
export type ControlAction = z.infer<typeof controlActionSchema>;
export type ApprovalDecision = 'pending' | 'approved' | 'denied';

export class AutonomyNotFoundError extends Error {
  constructor() {
    super('Conversation not found.');
  }
}
export class AutonomyConflictError extends Error {
  constructor(message = 'The conversation control is no longer current.') {
    super(message);
  }
}

export interface AutonomyStore {
  read(scope: Scope): Promise<Control>;
  readTurn(scope: TurnScope): Promise<Control>;
  update(scope: Scope, action: ControlAction): Promise<Control>;
  setRunObjective(
    scope: TurnScope,
    action: ObjectiveChange,
    expected: Objective | null,
  ): Promise<Objective>;
  continueObjective(scope: TurnScope): Promise<string | null>;
  steer(scope: TurnScope, consumedIds: readonly string[]): Promise<ControlSteering[]>;
  seal(scope: TurnScope, consumedIds: readonly string[]): Promise<boolean>;
  approvalDecision(scope: TurnScope, id: string): Promise<ApprovalDecision | null>;
  request(scope: TurnScope, request: ControlRequest): Promise<string | null>;
  worker(scope: TurnScope, worker: ControlWorker): Promise<ControlWorker>;
  heartbeat(scope: TurnScope): Promise<boolean>;
}
