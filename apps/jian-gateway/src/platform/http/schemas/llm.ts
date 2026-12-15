import { z } from 'zod';
import { chatSources } from '../../../core/llm/chat-sources.js';
import { reasoningEfforts } from '../../../core/llm/ports.js';
import { chatProviderKinds } from '../../../core/providers/provider.js';
import { browserCommand } from '../../../core/runtime/browser-tools.js';
import { runtimeToolNames } from '../../../core/runtime/runtime-tools.js';

export const providerKind = z.enum(chatProviderKinds);
export const modelResponse = z.object({
  id: z.string(),
  displayName: z.string().optional(),
  contextWindow: z.number().int().positive().optional(),
  maxOutputTokens: z.number().int().positive().optional(),
  inputModalities: z.array(z.string()).optional(),
  outputModalities: z.array(z.string()).optional(),
  reasoningEfforts: z.array(z.string()).optional(),
  fast: z.boolean().optional(),
  family: z.string().optional(),
  lifecycle: z.string().optional(),
  tools: z.boolean().optional(),
  price: z.object({ inputPerMillion: z.number(), outputPerMillion: z.number() }).optional(),
});
const toolSchema = z.object({
  name: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
  description: z.string().max(4_000),
  inputSchema: z.record(z.string(), z.unknown()),
});
const toolResultPart = z.object({
  type: z.literal('tool-result'),
  toolCallId: z.string().max(200),
  toolName: z.string().max(64),
  output: z.unknown(),
  isError: z.boolean().optional(),
});
const textPart = z.object({ type: z.literal('text'), text: z.string().max(200_000) });
const imagePart = z.object({
  type: z.literal('image'),
  data: z.string().max(20_000_000),
  mediaType: z.string().startsWith('image/').max(200),
  filename: z.string().max(255).optional(),
});
const filePart = z.object({
  type: z.literal('file'),
  data: z.string().max(20_000_000),
  mediaType: z.string().max(200),
  filename: z.string().max(255).optional(),
});
const toolCallPart = z.object({
  type: z.literal('tool-call'),
  toolCallId: z.string().max(200),
  toolName: z.string().max(64),
  input: z.unknown(),
});
const messageText = z.string().max(200_000);
const conversationRoles = [
  z.object({
    role: z.literal('user'),
    content: z.union([
      messageText,
      z
        .array(z.discriminatedUnion('type', [textPart, imagePart, filePart]))
        .min(1)
        .max(100),
    ]),
  }),
  z.object({
    role: z.literal('assistant'),
    content: z.union([
      messageText,
      z
        .array(z.discriminatedUnion('type', [textPart, filePart, toolCallPart, toolResultPart]))
        .min(1)
        .max(100),
    ]),
  }),
  z.object({ role: z.literal('tool'), content: z.array(toolResultPart).min(1).max(100) }),
] as const;
const conversationMessage = z.discriminatedUnion('role', conversationRoles);
const modelOptions = z.object({
  provider: providerKind,
  accountId: z.uuid().optional(),
  modelId: z.string().min(1).max(200),
  tools: z.array(toolSchema).max(64).optional(),
  maxOutputTokens: z.number().int().min(1).max(64_000).optional(),
  temperature: z.number().min(0).max(2).optional(),
});
export const chatBody = modelOptions.extend({
  messages: z
    .array(
      z.discriminatedUnion('role', [
        z.object({ role: z.literal('system'), content: messageText }),
        ...conversationRoles,
      ]),
    )
    .min(1)
    .max(200),
});
export const agentChatBody = modelOptions.extend({
  messages: z.array(conversationMessage).min(1).max(199),
});
export const agentTurnBody = modelOptions.extend({
  protection: z.enum(['auto', 'full']).optional(),
  objective: z.string().trim().min(1).max(4000).optional(),
  provider: providerKind
    .optional()
    .describe('Omit with modelId to use the default for a new conversation.'),
  modelId: modelOptions.shape.modelId.optional(),
  reasoningEffort: z.enum(reasoningEfforts).optional(),
  fast: z.boolean().optional(),
  conversationId: z.uuid().optional(),
  sources: chatSources.optional(),
  inspectorBrowser: z.boolean().optional(),
  requestId: z
    .uuid()
    .optional()
    .describe('Reuse this id with the same turn payload to resume an interrupted request.'),
  messages: z.array(conversationMessage).min(1).max(50),
  runtimeTools: z.array(z.enum(runtimeToolNames)).max(runtimeToolNames.length).optional(),
});
export const modelUsage = z.object({
  inputTokens: z.number().nullable(),
  contextInputTokens: z.number().nullable().optional(),
  outputTokens: z.number().nullable(),
  totalTokens: z.number().nullable(),
  cachedInputTokens: z.number().nullable(),
  costUsd: z.number().nullable(),
});

export const llmStreamEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('steering'), id: z.uuid(), text: z.string() }),
  z.object({
    type: z.literal('browser-request'),
    requestId: z.uuid(),
    conversationId: z.uuid(),
    command: browserCommand,
  }),
  z.object({ type: z.literal('conversation'), conversationId: z.uuid() }),
  z.object({ type: z.literal('text-delta'), text: z.string() }),
  toolCallPart,
  toolResultPart,
  z.object({ type: z.literal('usage'), usage: modelUsage }),
  z.object({ type: z.literal('finish'), reason: z.string() }),
  z.object({ type: z.literal('error'), error: z.string() }),
]);

export const completionResponse = z.object({
  provider: providerKind,
  modelId: z.string(),
  text: z.string(),
  finishReason: z.string(),
  toolCalls: z.array(
    z.object({ toolCallId: z.string(), toolName: z.string(), input: z.unknown() }),
  ),
  usage: modelUsage,
});
