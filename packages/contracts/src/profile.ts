import { z } from 'zod';
import { MAX_MESSAGE_MEDIA } from './media.js';
import {
  modelSelectionSchema,
  providerCredentialSchema,
  reasoningEffortSchema,
} from './providers.js';
import { ABSOLUTE_PATH } from './remote.js';
import { credentialSchema } from './security.js';

const endpointSchema = z.url().refine((value) => {
  const url = new URL(value);

  return (
    ['http:', 'https:'].includes(url.protocol) &&
    !url.username &&
    !url.password &&
    !value.includes('#')
  );
}, 'Use an HTTP(S) endpoint without embedded credentials or fragments');

export const modelSchema = z
  .strictObject({
    provider: z.enum([
      'openai',
      'anthropic',
      'google',
      'openrouter',
      'ollama',
      'openai-compatible',
      'openai-codex',
    ]),
    modelId: z.string().trim().min(1).max(160),
    apiKeyEnv: z
      .string()
      .regex(
        /^(?:JIAN_PROVIDER_[A-Z0-9_]+|ANTHROPIC_API_KEY|ANTHROPIC_API_TOKEN|GEMINI_API_TOKEN|GEMINI_API_KEY|GOOGLE_GENERATIVE_AI_API_KEY|OPENAI_API_KEY)$/,
      )
      .optional(),
    providerId: z.uuid().optional(),
    // Frozen with the run so the request is built the same way the owner configured it, long
    // after the provider record may have been replaced.
    credential: providerCredentialSchema.optional(),
    baseURL: endpointSchema.optional(),
    // Frozen with the run: the effort chosen next to the model is what the request carries.
    reasoningEffort: reasoningEffortSchema.optional(),
    // Frozen with the run as well: a turn started fast finishes fast.
    fast: z.boolean().optional(),
  })
  .superRefine((value, ctx) => {
    if (value.apiKeyEnv && value.providerId) {
      ctx.addIssue({ code: 'custom', message: 'Configure at most one provider reference' });
    }

    if (value.provider === 'openai-compatible' && !value.baseURL) {
      ctx.addIssue({ code: 'custom', message: 'baseURL is required for compatible providers' });
    }

    if (value.provider === 'ollama' && !value.baseURL) {
      ctx.addIssue({ code: 'custom', message: 'baseURL is required for Ollama' });
    }

    if (value.baseURL && !/^https?:\/\//.test(value.baseURL)) {
      ctx.addIssue({ code: 'custom', message: 'baseURL must use HTTP(S)' });
    }
  });

/**
 * A value the gateway sends but never shows back: typed once and kept encrypted, or read from
 * the host environment. Sending `value` replaces what is stored; leaving it out keeps it.
 */
export const mcpValueSchema = z.strictObject({
  name: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  value: credentialSchema.optional(),
  fromEnv: z
    .string()
    .regex(/^JIAN_MCP_[A-Z0-9_]+$/)
    .optional(),
});

/**
 * How a server proves who is calling it.
 *
 * `headers` covers every scheme a server can want, because the owner writes the header itself:
 * `Authorization: Bearer …`, `Authorization: Basic …`, or something proprietary. `oauth` hands
 * the whole exchange to the server's own authorization server, and the owner signs in once.
 */
export const mcpAuthSchema = z.enum(['none', 'headers', 'oauth']);

/**
 * A confidential OAuth client's secret, same write-once shape as a header value: send `value`
 * to store it, omit `value` to keep the stored one, omit the whole field to clear it.
 */
export const mcpOauthClientSecretSchema = z.strictObject({
  value: credentialSchema.optional(),
  fromEnv: z
    .string()
    .regex(/^JIAN_MCP_[A-Z0-9_]+$/)
    .optional(),
});

/** A server's name: how agents address it, and the start of each of its tools' names. */
export const mcpNameSchema = z.string().regex(/^[a-z0-9_]{1,30}$/);

/**
 * What a server's name can keep of any text, within `room` characters: lowercase letters without
 * accents, digits, and one underscore for each run of anything else. Empty when nothing is left.
 */
export function mcpNameOf(text: string, room = 30): string {
  return text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, room)
    .replace(/_+$/, '');
}

/** The owner's new name for a server: its sign-in and keys go with it. */
export const mcpRenameSchema = z.strictObject({ name: mcpNameSchema });

export const mcpSchema = z
  .strictObject({
    name: mcpNameSchema,
    /** `http` talks to a URL; `stdio` runs a command on this machine and speaks over its pipes. */
    transport: z.enum(['http', 'stdio']).default('http'),
    url: endpointSchema.optional(),
    auth: mcpAuthSchema.default('none'),
    headers: z.array(mcpValueSchema).max(10).default([]),
    command: z.string().trim().min(1).max(400).optional(),
    args: z.array(z.string().max(400)).max(30).default([]),
    env: z.array(mcpValueSchema).max(20).default([]),
    /**
     * Pre-registered OAuth client id when the authorization server has no
     * `registration_endpoint` (RFC 7591). GitHub's Copilot MCP auth server is one such AS —
     * create a GitHub OAuth App (or GitHub App) whose callback is this gateway's MCP OAuth
     * callback, then put its client id here. Servers that support dynamic registration leave
     * this empty.
     */
    oauthClientId: z.string().trim().min(1).max(200).optional(),
    /** Issuer that registered the client. Use the exact value from its OAuth metadata. */
    oauthIssuer: endpointSchema
      .refine((value) => !value.includes('?'), 'Use an issuer URL without a query')
      .optional(),
    /** Optional secret for that client id. Required by GitHub OAuth Apps; public PKCE clients omit it. */
    oauthClientSecret: mcpOauthClientSecretSchema.optional(),
    /** The server's own names of tools the owner switched off: the agent is never offered them. */
    disabledTools: z.array(z.string().min(1).max(200)).max(200).default([]),
  })
  .superRefine((value, ctx) => {
    if (value.transport === 'http' && !value.url) {
      ctx.addIssue({ code: 'custom', message: 'An HTTP server needs a URL', path: ['url'] });
    }

    if (value.transport === 'stdio' && !value.command) {
      ctx.addIssue({
        code: 'custom',
        message: 'A command server needs a command',
        path: ['command'],
      });
    }

    // OAuth is the server's own exchange over HTTP; a command server has no browser to send
    // the owner to, and nothing to redirect back to.
    if (value.auth === 'oauth' && value.transport !== 'http') {
      ctx.addIssue({ code: 'custom', message: 'OAuth needs an HTTP server', path: ['auth'] });
    }

    if (
      value.auth !== 'oauth' &&
      (value.oauthClientId || value.oauthClientSecret || value.oauthIssuer)
    ) {
      ctx.addIssue({
        code: 'custom',
        message: 'OAuth client credentials only apply when authentication is OAuth',
        path: ['oauthClientId'],
      });
    }
  });

/**
 * The installation's MCP servers, in the order the owner keeps them. Every agent reaches each
 * one; a name is how a server is addressed, so two never share it.
 */
export const mcpServerListSchema = z
  .array(mcpSchema)
  .max(50)
  .superRefine((servers, ctx) => {
    const names = servers.map((server) => server.name);
    if (new Set(names).size !== names.length) {
      ctx.addIssue({ code: 'custom', message: 'MCP server names must be unique' });
    }
  });

/** The whole list, replaced at once: a value left out of a header keeps the stored one. */
export const mcpServerListInputSchema = z.strictObject({ servers: mcpServerListSchema });

/**
 * One server as the form holds it, before it is saved. Typed values are used as typed; a value
 * left out is the one stored under the same name, the way saving would keep it.
 */
export const mcpDraftCheckSchema = z.strictObject({ server: mcpSchema });

/** What a server answered when the owner asked whether it works. */
export const mcpStatusSchema = z.strictObject({
  name: z.string(),
  reachable: z.boolean(),
  /** Everything the server offers. The agent still loads a tool before it can call it. */
  tools: z
    .array(z.strictObject({ name: z.string(), description: z.string().max(600).optional() }))
    .max(500)
    .default([]),
  error: z.string().max(300).optional(),
  /** Where the owner has to sign in, when the server asked for it and nobody has yet. */
  authorizationUrl: z.url().max(2000).optional(),
  checkedAt: z.iso.datetime(),
});

/**
 * Who this gateway is to an authorization server that takes a client id metadata document (the
 * MCP spec's alternative to registering): the server fetches it from `client_id`, its own
 * address, and lets the sign-in return only to `redirect_uris`. It names no secret, as there is
 * none: the client is public and proves each sign-in with PKCE.
 */
export const mcpClientDocumentSchema = z.strictObject({
  client_id: z.url(),
  client_name: z.literal('Jian'),
  client_uri: z.url(),
  logo_uri: z.url().optional(),
  redirect_uris: z.array(z.url()).length(1),
  grant_types: z.tuple([z.literal('authorization_code'), z.literal('refresh_token')]),
  response_types: z.tuple([z.literal('code')]),
  token_endpoint_auth_method: z.literal('none'),
});

export const identitySchema = z.strictObject({
  role: z.string().max(1000).default(''),
  tone: z.string().max(1000).default(''),
  goals: z.array(z.string().max(500)).max(10).default([]),
  boundaries: z.array(z.string().max(500)).max(10).default([]),
});

/**
 * The least a fixed compaction point may be, in tokens. Below it an agent with its tools and
 * instructions loaded would summarise every few steps, and each summary costs a call.
 */
export const MIN_COMPACT_AT = 50_000;
/** The most a fixed compaction point may be, in tokens: past any model's window. */
export const MAX_COMPACT_AT = 20_000_000;

/**
 * Where an agent's conversations are summarised. `auto` is near the end of the model's window;
 * a number is a size in the model's tokens, held at run time to no later than `auto` for the
 * model in use, since past that the next answer might not fit.
 */
export const compactAtSchema = z.union([
  z.literal('auto'),
  z.number().int().min(MIN_COMPACT_AT).max(MAX_COMPACT_AT),
]);

export const contextPolicySchema = z
  .strictObject({
    // The ceilings follow the model's own window, so a million-token model is not run inside a
    // budget written for a small one. The defaults here are the floor a profile starts from
    // before a model is chosen; the run's own policy is derived from what that model holds.
    inputTokens: z.number().int().min(16000).max(20_000_000).default(32000),
    outputTokens: z.number().int().min(256).max(1_000_000).default(4096),
    memoryTokens: z.number().int().min(0).max(32000).default(1500),
    historyTokens: z.number().int().min(0).max(20_000_000).default(6000),
    toolResultTokens: z.number().int().min(128).max(32000).default(1500),
    // A runaway-loop backstop, not a context or cumulative token limit.
    maxSteps: z.number().int().min(1).max(500).default(500),
    // The owner's, per agent: a run keeps the profile's choice over the policy its model gives.
    // A policy stored before there was a choice reads as `auto`.
    compactAt: compactAtSchema.default('auto'),
    // Accepted for stored profiles and old clients; no longer stops a run. Remove only after
    // those records and clients have migrated.
    maxRunTokens: z.number().int().min(32000).max(20_000_000).optional(),
  })
  .refine((policy) => policy.outputTokens < policy.inputTokens, {
    message: 'Output reservation must be smaller than the input budget',
    path: ['outputTokens'],
  });

/**
 * The profile picture travels inline so every client renders it from the profile it already
 * fetched. It stays out of `identity` because identity is serialized into the system prompt
 * and is writable by a self-managing agent; base64 belongs in neither. The cap keeps a
 * profile write inside the 256 KB request body limit — roughly a 256x256 JPEG.
 */
export const avatarSchema = z
  .string()
  .regex(
    /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/,
    'Use an inline PNG, JPEG or WebP image',
  )
  .max(100_000, 'The picture must stay under 100 kB encoded');

/**
 * The one line the other agents of this installation read about this one. Discovery shows the
 * name and this text, and nothing else ever crosses: instructions, identity, memories and
 * history stay inside the profile. Empty until the owner writes it.
 */
const summaryText = z.string().trim().max(280);

export const summarySchema = summaryText.default('');

export const profileSchema = z.strictObject({
  name: z.string().trim().min(1).max(100),
  instructions: z.string().trim().min(1).max(8_000),
  summary: summarySchema,
  avatar: avatarSchema.nullable().default(null),
  // Retained for existing installations and old runs; new profiles choose models per run.
  model: modelSchema.default({ provider: 'openai', modelId: 'unconfigured' }),
  identity: identitySchema.default(() => identitySchema.parse({})),
  contextPolicy: contextPolicySchema.default(() => contextPolicySchema.parse({})),
  /**
   * Deprecated. Workspace-confined shell and file tools are always available; the panel no
   * longer exposes this switch. Kept on the wire so older clients keep parsing. Ignored for
   * enforcement — treated as always on. Remote Control is gated by machine ACL only.
   */
  allowShell: z.boolean().default(true),
});

export const profilePatchSchema = profileSchema.partial().extend({
  expectedVersion: z.number().int().positive(),
  // Without the default: a patch that does not mention the summary was filling one in, and
  // every edit made elsewhere, such as a renamed agent, erased it.
  summary: summaryText.optional(),
  // Absent keeps the current picture; an explicit null removes it.
  avatar: avatarSchema.nullable().optional(),
  model: modelSchema.optional(),
  identity: identitySchema.optional(),
  // Replaced whole, not merged: a client changing one field (`compactAt`) sends the rest as it
  // read it, or what it left out goes back to its default.
  contextPolicy: contextPolicySchema.optional(),
  allowShell: z.boolean().optional(),
});

/** How many folders or repositories one conversation can work on at once. */
export const MAX_WORKSPACE_ITEMS = 10;

/** The channel of chats the owner starts with a profile through the panel. */
export const GATEWAY_SESSION_CHANNEL = 'gateway';
/** Where an agent reviews its own turns and says what it kept: one per profile. */
export const LEARNING_SESSION_CHANNEL = 'learning';
export const TASK_SESSION_CHANNEL = 'task';

/** A Gateway chat can be attached to a coding project; channel conversations never use this. */
const sessionWorkspaceFields = {
  /** Several repositories at once; a single one may also come as `projectId`. */
  projectIds: z.array(z.uuid()).max(MAX_WORKSPACE_ITEMS).optional(),
  /**
   * Folders on the owner's computer, the machine's or this gateway's own. Never with projects.
   * Windows paths too: the desktop app's folder dialog answers `C:\…` there.
   */
  folders: z
    .array(z.string().min(1).max(4096).regex(ABSOLUTE_PATH))
    .max(MAX_WORKSPACE_ITEMS)
    .optional(),
  /** Where on the machine its repositories are cloned, chosen by the owner. */
  cloneInto: z.string().min(1).max(4096).regex(ABSOLUTE_PATH).optional(),
};

export const gatewaySessionInputSchema = z.strictObject({
  projectId: z.uuid().optional(),
  remoteMachineId: z.uuid().nullable().optional(),
  ...sessionWorkspaceFields,
});

export const gatewaySessionTargetSchema = z.strictObject({
  projectId: z.uuid().nullable(),
  remoteMachineId: z.uuid().nullable(),
  ...sessionWorkspaceFields,
});

export const sessionSchema = z.strictObject({
  // Absent on purpose: the agent names the conversation from its first message, and the owner
  // renames it whenever they like. Asking for a name before there is anything to name is not
  // a decision anyone can make well.
  title: z.string().trim().min(1).max(160).optional(),
  channel: z
    .string()
    .regex(/^[a-z0-9_-]{1,40}$/)
    .refine(
      (channel) =>
        channel !== GATEWAY_SESSION_CHANNEL &&
        channel !== LEARNING_SESSION_CHANNEL &&
        channel !== TASK_SESSION_CHANNEL,
      {
        message: 'Internal conversations are opened by the gateway itself',
      },
    )
    .default('api'),
});

export const sessionPinSchema = z.strictObject({
  pinned: z.boolean(),
});

export const sessionRenameSchema = z.strictObject({
  title: z.string().trim().min(1).max(160),
});

/**
 * Whether the agent asks before it acts in this conversation. `ask` pauses every action — a
 * command or file change on a machine, a change in a connected service, something sent to
 * someone else — until a person who may approve says yes; `full` lets them run. Reading,
 * searching and answering never ask.
 */
/**
 * Whether the agent asks before it acts in a conversation: `ask` waits for a person, `full`
 * acts, and `auto` acts unless a guardrail finds the action catastrophic — destroying data,
 * infrastructure or backups beyond repair, or putting credentials where they leak — and then
 * refuses it without waiting for anyone.
 */
export const protectionModeSchema = z.enum(['ask', 'auto', 'full']);

export const sessionProtectionSchema = z.strictObject({ protection: protectionModeSchema });

/** The model this conversation runs on, over the profile's defaults. Null goes back to them. */
export const sessionModelSchema = z.strictObject({
  model: modelSelectionSchema.nullable(),
});

/**
 * Short durable goal for a conversation. Kept small on purpose: auto-continue and
 * system injection re-send this text, so shell dumps and stack traces must not land here.
 */
export const MAX_OBJECTIVE_TEXT = 280;

/**
 * What this conversation is working toward until it is done, blocked on the owner, or cancelled.
 * Survives across turns; the agent loop keeps going while status is `open`.
 */
export const sessionObjectiveSchema = z.strictObject({
  text: z.string().trim().min(1).max(MAX_OBJECTIVE_TEXT),
  status: z.enum(['open', 'blocked', 'done', 'cancelled']),
  updatedAt: z.iso.datetime(),
  /** Auto-follow-up runs since the last human or explicit tool status change. */
  continuations: z.number().int().nonnegative().max(100).default(0),
  /** Why it is blocked, or a short completion note. */
  note: z.string().trim().min(1).max(500).optional(),
});

/** Owner or panel write: set a new open objective, or mark the current one done/cancelled. */
export const sessionObjectiveInputSchema = z
  .strictObject({
    text: z.string().trim().min(1).max(MAX_OBJECTIVE_TEXT).optional(),
    status: z.enum(['open', 'blocked', 'done', 'cancelled']).optional(),
    note: z.string().trim().min(1).max(500).optional(),
  })
  .refine((input) => Boolean(input.text) || Boolean(input.status), {
    message: 'An objective write needs text or a status',
  });

export const submitSchema = z
  .strictObject({
    replyToId: z.uuid().optional(),
    mediaIds: z.array(z.uuid()).max(MAX_MESSAGE_MEDIA).optional(),
    // May be empty when attachments are the message, as a voice note is.
    text: z.string().trim().max(8_000),
    requestKey: z.string().min(1).max(120),
    model: modelSelectionSchema.optional(),
  })
  .refine((input) => input.text.length > 0 || Boolean(input.mediaIds?.length), {
    message: 'A message needs text or an attachment',
    path: ['text'],
  });

export const memoryKeySchema = z.string().regex(/^[a-z0-9_-]{1,100}$/);

/** How long a flash memory lasts, in hours: a day unless the agent asks for less. */
export const FLASH_MEMORY_HOURS = { min: 1, max: 24, default: 24 } as const;

/**
 * A memory as the agent writes it. `flash` makes it temporary: recalled like any other until
 * `expiresInHours` pass, then gone. Left out on an update, the memory keeps what it is and,
 * when flash, when it expires; `flash: false` makes a flash memory permanent.
 */
export const memorySchema = z.strictObject({
  key: memoryKeySchema,
  content: z.string().trim().min(1).max(4_000),
  expectedVersion: z.number().int().nonnegative(),
  flash: z.boolean().optional(),
  expiresInHours: z
    .number()
    .int()
    .min(FLASH_MEMORY_HOURS.min)
    .max(FLASH_MEMORY_HOURS.max)
    .optional(),
});

/** How many memories one can be linked to: enough for a topic, few enough to stay a topic. */
export const MEMORY_LINK_LIMIT = 12;

/** How many projects one memory can be pinned to. */
export const MEMORY_PROJECT_LIMIT = 20;

/** The whole set of projects a memory is pinned to; an empty one unpins it everywhere. */
export const memoryProjectsSchema = z.strictObject({
  projectIds: z.array(z.uuid()).max(MEMORY_PROJECT_LIMIT),
});

/** The owner rewriting a memory from the panel, against the version they read. */
export const memoryEditSchema = z.strictObject({
  content: z.string().trim().min(1).max(4_000),
  expectedVersion: z.number().int().positive(),
});

export type McpStatus = z.infer<typeof mcpStatusSchema>;
export type McpClientDocument = z.infer<typeof mcpClientDocumentSchema>;
export type McpServer = z.infer<typeof mcpSchema>;
export type SessionObjective = z.infer<typeof sessionObjectiveSchema>;
export type McpValue = z.infer<typeof mcpValueSchema>;
export type Identity = z.infer<typeof identitySchema>;
export type ContextPolicy = z.infer<typeof contextPolicySchema>;
export type CompactAt = z.infer<typeof compactAtSchema>;

export type ProtectionMode = z.infer<typeof protectionModeSchema>;
