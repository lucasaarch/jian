/** Wire schemas shared by conversation execution and its HTTP adapter. */
import { z } from 'zod';
import { browserCommandSchema } from '#gateway/features/browser/protocol.js';
import { conversationSources } from '#gateway/features/conversations/protocol.js';
import { reasoningEffortSchema } from '#gateway/features/inference/types.js';
import { chatModelProviders } from '#gateway/features/providers/accounts.js';

const chatProvider = chatModelProviders;
const modelId = z.string().trim().min(1).max(200);
const textPart = z.object({ type: z.literal('text'), text: z.string().max(200_000) });
const encodedAttachment = z.base64().min(4).max(20_000_000);
const attachmentName = z
  .string()
  .max(255)
  .refine((value) => !value.includes('\0'))
  .optional();
const safeMediaType = z
  .string()
  .max(200)
  .regex(/^[a-z0-9.+_-]+\/[a-z0-9.+_-]+$/i);
const imagePart = z.object({
  type: z.literal('image'),
  data: encodedAttachment,
  mediaType: safeMediaType.refine((value) => value.startsWith('image/')),
  filename: attachmentName,
});
const filePart = z.object({
  type: z.literal('file'),
  data: encodedAttachment,
  mediaType: safeMediaType,
  filename: attachmentName,
  transcript: z
    .string()
    .max(100_000)
    .refine((value) => !value.includes('\0'))
    .optional(),
});
const toolCallPart = z.object({
  type: z.literal('tool-call'),
  toolCallId: z.string().max(200),
  toolName: z.string().max(64),
  input: z.unknown(),
});
const toolResultPart = z.object({
  type: z.literal('tool-result'),
  toolCallId: z.string().max(200),
  toolName: z.string().max(64),
  output: z.unknown(),
  isError: z.boolean().optional(),
});
export const conversationContentPart = z.discriminatedUnion('type', [
  textPart,
  imagePart,
  filePart,
]);
const userMessage = z.object({
  role: z.literal('user'),
  content: z.union([z.string().max(200_000), z.array(conversationContentPart).min(1).max(100)]),
});
const assistantMessage = z.object({
  role: z.literal('assistant'),
  content: z.union([
    z.string().max(200_000),
    z
      .array(z.discriminatedUnion('type', [textPart, filePart, toolCallPart, toolResultPart]))
      .min(1)
      .max(100),
  ]),
});
const toolMessage = z.object({
  role: z.literal('tool'),
  content: z.array(toolResultPart).min(1).max(100),
});
const savedConversationMessage = z.discriminatedUnion('role', [
  userMessage,
  assistantMessage,
  toolMessage,
]);
const chatMessage = z.discriminatedUnion('role', [
  z.object({ role: z.literal('system'), content: z.string().max(200_000) }),
  userMessage,
  assistantMessage,
  toolMessage,
]);
const toolSchema = z.object({
  name: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
  description: z.string().max(4_000),
  inputSchema: z.record(z.string(), z.unknown()),
});
const modelOptions = {
  provider: chatProvider,
  accountId: z.uuid().optional(),
  modelId,
  tools: z.array(toolSchema).max(64).optional(),
  maxOutputTokens: z.number().int().min(1).max(64_000).optional(),
  temperature: z.number().min(0).max(2).optional(),
  reasoningEffort: reasoningEffortSchema.optional(),
  fast: z.boolean().optional(),
};

/**
 * Saved-turn payload shared with the Desktop. The Gateway builds its own tool catalog;
 * clients cannot install executable tool definitions by submitting a prompt.
 */
export const turnStartBodySchema = z.strictObject({
  ...modelOptions,
  composerCommand: z.enum(['compact']).optional(),
  provider: chatProvider.optional(),
  modelId: modelId.optional(),
  /** Accepted for older Desktop clients; the Gateway always starts turns with Full Access. */
  protection: z.enum(['auto', 'full']).optional(),
  conversationId: z.uuid().optional(),
  sources: conversationSources.optional(),
  inspectorBrowser: z.boolean().optional(),
  requestId: z.uuid().optional(),
  messages: z.array(savedConversationMessage).min(1).max(50),
  runtimeTools: z
    .array(z.enum(['text_length']))
    .max(1)
    .optional(),
});
export type TurnStartBody = z.infer<typeof turnStartBodySchema>;

/** Stateless chat retains the shared Desktop model, message, and tool fields. */
export const turnChatBodySchema = z.object({
  ...modelOptions,
  provider: chatProvider,
  modelId,
  messages: z.array(chatMessage).min(1).max(200),
  runtimeTools: z
    .array(z.enum(['text_length']))
    .max(1)
    .optional(),
});
export type TurnChatBody = z.infer<typeof turnChatBodySchema>;

export const turnAgentChatBodySchema = z.object({
  ...modelOptions,
  provider: chatProvider,
  modelId,
  messages: z.array(savedConversationMessage).min(1).max(199),
  runtimeTools: z
    .array(z.enum(['text_length']))
    .max(1)
    .optional(),
});
export type TurnAgentChatBody = z.infer<typeof turnAgentChatBodySchema>;

const usageSchema = z.object({
  inputTokens: z.number().nullable(),
  contextInputTokens: z.number().nullable().optional(),
  outputTokens: z.number().nullable(),
  totalTokens: z.number().nullable(),
  cachedInputTokens: z.number().nullable(),
  costUsd: z.number().nullable(),
  contextBreakdown: z
    .object({
      conversation: z.number().int().nonnegative(),
      tools: z.number().int().nonnegative(),
      skills: z.number().int().nonnegative(),
      memories: z.number().int().nonnegative().default(0),
      instructions: z.number().int().nonnegative(),
      other: z.number().int().nonnegative(),
    })
    .optional(),
});
/** Event payloads keep the legacy LLM stream union so the Desktop keeps one renderer. */
export const turnEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('conversation'), conversationId: z.uuid() }),
  z.object({
    type: z.literal('browser-request'),
    requestId: z.uuid(),
    conversationId: z.uuid(),
    command: browserCommandSchema,
  }),
  z.object({ type: z.literal('text-delta'), text: z.string() }),
  z.object({
    type: z.literal('tool-call'),
    toolCallId: z.string(),
    toolName: z.string(),
    input: z.unknown(),
    phase: z.enum(['queued', 'running']).optional(),
  }),
  z.object({
    type: z.literal('tool-result'),
    toolCallId: z.string(),
    toolName: z.string(),
    output: z.unknown(),
    isError: z.boolean().optional(),
  }),
  z.object({
    type: z.literal('steering'),
    id: z.uuid(),
    text: z.string(),
    newSegment: z.literal(true).optional(),
  }),
  z.object({ type: z.literal('usage'), usage: usageSchema }),
  z.object({ type: z.literal('finish'), reason: z.string() }),
  z.object({ type: z.literal('error'), error: z.string() }),
]);
export type TurnStreamEvent = z.infer<typeof turnEventSchema>;

export const completionResponseSchema = z.object({
  provider: chatProvider,
  modelId: z.string(),
  text: z.string(),
  finishReason: z.string(),
  toolCalls: z.array(
    z.object({ toolCallId: z.string(), toolName: z.string(), input: z.unknown() }),
  ),
  usage: usageSchema,
});
export type TurnCompletion = z.infer<typeof completionResponseSchema>;

const objectiveSchema = z.object({
  text: z.string().min(1).max(4_000),
  status: z.enum(['active', 'blocked', 'completed', 'cancelled']),
  note: z.string().max(4_000).optional(),
  continuations: z.number().int().min(0),
});
const controlRequestSchema = z.object({
  id: z.uuid(),
  kind: z.enum(['question', 'approval']),
  prompt: z.string().min(1).max(4_000),
  options: z.array(z.string().min(1).max(500)).max(12),
  workerId: z.uuid().optional(),
});
const controlWorkerSchema = z.object({
  id: z.uuid(),
  brief: z.string().min(1).max(4_000),
  status: z.enum(['running', 'completed', 'cancelled', 'failed']),
  result: z.string().max(20_000).optional(),
});
const controlSteeringSchema = z.object({
  id: z.uuid(),
  text: z.string().min(1).max(4_000),
});
const channelModelSchema = z.strictObject({
  provider: chatProvider,
  accountId: z.uuid(),
  modelId,
  reasoningEffort: z
    .enum(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'])
    .optional(),
  fast: z.boolean().optional(),
});
export const conversationControlSchema = z.object({
  /** Kept for older clients; responses always report Full Access. */
  protection: z.enum(['auto', 'full']),
  channelModel: channelModelSchema.optional(),
  objective: objectiveSchema.nullable(),
  runId: z.uuid().nullable(),
  /** Identifies the admitted request so a reopened Desktop can cancel it. */
  requestId: z.uuid().nullable().optional(),
  requests: z.array(controlRequestSchema),
  workers: z.array(controlWorkerSchema),
  steering: z.array(controlSteeringSchema),
});
export type ConversationControl = z.infer<typeof conversationControlSchema>;

/** The toolbar can view objectives and stop workers. Only the agent can change an objective. */
export const conversationControlActionSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('channel-model'), model: channelModelSchema.nullable() }),
  z.strictObject({ action: z.literal('protection'), mode: z.enum(['auto', 'full']) }),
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
export type ConversationControlAction = z.infer<typeof conversationControlActionSchema>;
