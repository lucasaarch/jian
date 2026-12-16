import { z } from 'zod';
import type { ConversationScope } from '#gateway/core/llm/conversation-ports.js';
import type { ChatContentPart } from '#gateway/core/llm/ports.js';
import type { CodingWorkspace } from '#gateway/core/runtime/coding-tools.js';
import { type RuntimeTool, toolInputSchema } from '#gateway/core/runtime/runtime-tools.js';
import { audioInputTypes, type ConversationAudio } from './audio.js';

export interface ConversationFile {
  id: string;
  name: string;
  mimeType: string;
  bytes: number;
  createdAt: string;
  origin: 'received' | 'generated';
}
export interface ConversationFiles {
  list(scope: ConversationScope, offset: number, limit: number): Promise<ConversationFile[]>;
  describe(
    scope: ConversationScope,
    id: string,
  ): Promise<(ConversationFile & { analysis: string | null }) | undefined>;
  read(
    scope: ConversationScope,
    id: string,
  ): Promise<(ConversationFile & { data: string; analysis: string | null }) | undefined>;
}

export function conversationFileTools(
  files: ConversationFiles,
  scope: ConversationScope,
  options: {
    workspace?: CodingWorkspace;
    audio?: Pick<ConversationAudio, 'transcribe'>;
    attach: (part: ChatContentPart) => void;
    signal?: AbortSignal;
  },
): RuntimeTool[] {
  const id = z.uuid();
  const offset = z.number().int().min(0).max(100_000_000).optional();
  const tools: RuntimeTool[] = [];
  function add<T extends z.ZodType>(
    name: string,
    description: string,
    schema: T,
    execute: (input: z.infer<T>) => Promise<Record<string, unknown>>,
  ) {
    tools.push({
      spec: { name, description, inputSchema: toolInputSchema(schema) },
      async execute(input) {
        const parsed = schema.safeParse(input);
        if (!parsed.success)
          return { error: 'Invalid file arguments. Use an ID from list_conversation_files.' };
        try {
          options.signal?.throwIfAborted();
          return await execute(parsed.data);
        } catch {
          options.signal?.throwIfAborted();
          return {
            error: 'The file operation failed. Check the attachment, format and destination.',
          };
        }
      },
    });
  }
  const missing = {
    error: 'File unavailable in this conversation. Check list_conversation_files.',
  };
  add(
    'list_conversation_files',
    'Find saved attachments in this conversation, newest first. Use before resending an existing file. No generation or download required.',
    z.strictObject({ offset }),
    async ({ offset = 0 }) => {
      const rows = await files.list(scope, offset, 21);
      return { files: rows.slice(0, 20), ...(rows.length > 20 && { nextOffset: offset + 20 }) };
    },
  );
  add(
    'send_conversation_file',
    'Attach the original saved file by ID to this reply. For resends use this once per file in order instead of generating replacements. Delivery is not confirmed.',
    z.strictObject({ id }),
    async ({ id }) => {
      const file = await files.describe(scope, id);
      if (!file) return missing;
      if (file.origin === 'generated') {
        if (file.mimeType.startsWith('image/')) return { imageId: id };
        if (file.mimeType.startsWith('audio/'))
          return { audioId: id, ...(file.analysis && { transcript: file.analysis }) };
      }
      return { fileId: id, filename: file.name };
    },
  );
  add(
    'read_conversation_file',
    'Inspect a saved attachment. Read text or speech in chunks by character offset. Images and PDFs are supplied directly to the model.',
    z.strictObject({ id, offset }),
    async ({ id, offset = 0 }) => {
      const file = await files.read(scope, id);
      if (!file) return missing;
      const { data, mimeType: mediaType, name: filename } = file;
      const audioType = audioInputTypes.find((type) => type === mediaType);
      if (mediaType.startsWith('text/') || audioType) {
        const text = audioType
          ? (file.analysis ??
            (await options.audio?.transcribe(
              scope.tenantId,
              { data, mediaType: audioType },
              options.signal,
              scope.agentId,
            )))
          : Buffer.from(data, 'base64').toString('utf8');
        if (!text) return { error: 'No transcript available. Check the transcription account.' };
        return {
          filename,
          text: text.slice(offset, offset + 8000),
          ...(text.length > offset + 8000 && { nextOffset: offset + 8000 }),
        };
      }
      if (!mediaType.startsWith('image/') && mediaType !== 'application/pdf')
        return { error: 'This file type cannot be previewed.' };
      options.attach({
        type: mediaType.startsWith('image/') ? 'image' : 'file',
        mediaType,
        filename,
        data,
      });
      return { filename, mediaType, attachedForInspection: true };
    },
  );
  const workspace = options.workspace;
  if (workspace?.saveAttachment)
    add(
      'download_conversation_file',
      'Save a copy in the active workspace at a new relative path. Existing files cannot be overwritten.',
      z.strictObject({
        id,
        path: z.string().min(1).max(1024),
        rootIndex: z.number().int().positive().optional(),
      }),
      async ({ id, path, rootIndex = 1 }) => {
        const root = (workspace.roots ?? [workspace])[rootIndex - 1];
        if (!root?.saveAttachment) return { error: 'Choose an available workspace root.' };
        const file = await files.read(scope, id);
        if (!file) return missing;
        await root.saveAttachment(path, Buffer.from(file.data, 'base64'), options.signal);
        return { path, bytes: file.bytes, rootIndex };
      },
    );
  return tools;
}
