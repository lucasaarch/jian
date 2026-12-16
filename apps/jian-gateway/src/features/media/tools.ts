/**
 * Model tools for reusable conversation attachments and configured generation.
 * Results contain stable file IDs, which the Desktop resolves to binary
 * content. Sending an attachment again reuses the same ID and original bytes.
 */
import { z } from 'zod';
import { config } from '#gateway/config.js';
import { db } from '#gateway/database/default.js';
import { lockWritableTurn } from '#gateway/features/conversations/turn-state.js';
import {
  defineTool,
  type ToolContext,
  type ToolExecutionContext,
} from '#gateway/features/runtime/tools.js';
import { workspacePath, writeWorkspaceAttachment } from '#gateway/features/workspace/files.js';
import { generateImage, generateSpeech, readMediaDefaults, transcribeAudio } from './generation.js';
import { previewByteLimit, previewFormats } from './inspection.js';
import {
  cacheTranscript,
  describeFile,
  listFiles,
  presentation,
  readFile,
  saveGeneratedFile,
} from './storage.js';
import { audioInputTypes, type GeneratedMedia } from './types.js';

const id = z.uuid();
const file = z.strictObject({ id });
const offset = z.number().int().min(0).max(1_000_000).optional();
const missing = {
  error: 'The file is unavailable in this conversation. Use list_conversation_files first.',
};

function saveArtifact(
  context: ToolExecutionContext,
  name: string,
  media: GeneratedMedia,
  transcript?: string,
) {
  return db.transaction(async (tx) => {
    if (!(await lockWritableTurn(tx, context))) return undefined;
    return saveGeneratedFile(tx, context, context.toolId, name, media, transcript);
  });
}

const fileTools = [
  defineTool(
    'list_conversation_files',
    'List saved conversation attachments. Locate an existing file before reading or resending it.',
    z.strictObject({ offset }),
    false,
    async (context, { offset = 0 }) => {
      const rows = await listFiles(context, offset, 21);
      return { files: rows.slice(0, 20), nextOffset: rows.length > 20 ? offset + 20 : null };
    },
  ),
  defineTool(
    'send_conversation_file',
    'Attach an existing conversation file to the reply. Use this for a resend without regenerating it.',
    file,
    true,
    async (context, { id }) => {
      const saved = await describeFile(context, id);
      return saved ? presentation(saved) : missing;
    },
  ),
  defineTool(
    'read_conversation_file',
    'Read a saved file. Text and audio transcripts can be read by character offset. Images and PDFs are attached for inspection.',
    file.extend({ offset }),
    true,
    async (context, { id, offset = 0 }) => {
      const saved = await readFile(context, id);
      if (!saved) return missing;
      const inputType = audioInputTypes.find((type) => type === saved.mimeType);
      let text = saved.transcript ?? undefined;
      if (!text && inputType) {
        text = await transcribeAudio(
          context.tenantId,
          context.agentId,
          { mediaType: inputType, data: saved.content.toString('base64') },
          context.signal,
        );
        await cacheTranscript(context, id, text);
      }
      if (saved.mimeType.startsWith('text/')) text = saved.content.toString('utf8');
      if (text) {
        const end = offset + 8000;
        return {
          filename: saved.name,
          text: text.slice(offset, end),
          nextOffset: text.length > end ? end : null,
        };
      }
      if (previewFormats.has(saved.mimeType)) {
        const bytes = saved.content.byteLength;
        if (bytes > (context.remainingPreviewBytes ?? previewByteLimit))
          return {
            error:
              'The attachment exceeds the remaining preview limit. Inspect fewer files at once.',
          };
        return {
          inspectionFileId: id,
          filename: saved.name,
          mediaType: saved.mimeType,
          previewBytes: bytes,
        };
      }
      return { error: 'This attachment format cannot be inspected.' };
    },
  ),
];

const download = defineTool(
  'download_conversation_file',
  'Save an existing conversation file at a new path in the local workspace.',
  file.extend({
    path: z.string().min(1).max(1024),
    rootIndex: z.number().int().min(1).max(8).optional(),
  }),
  true,
  async (context, { id, path, rootIndex }) => {
    const saved = await readFile(context, id);
    if (!saved) return missing;
    await writeWorkspaceAttachment(
      await workspacePath(context, path, rootIndex, 'file', true),
      saved.content,
      context.signal,
    );
    return { path, bytes: saved.content.byteLength };
  },
);

const image = defineTool(
  'generate_image',
  'Generate an image with the configured image model and attach it to this reply. Use send_conversation_file to resend an existing image.',
  z.strictObject({ prompt: z.string().trim().min(1).max(4000) }),
  true,
  async (context, { prompt }) => {
    const selection = (await readMediaDefaults(context.tenantId, context.agentId))
      ?.imageGenerationModel;
    if (!selection) return { error: 'Choose an image generation model in Agent defaults.' };
    const asset = await generateImage(context.tenantId, selection, prompt, context.signal);
    const extension = asset.mimeType === 'image/jpeg' ? 'jpg' : asset.mimeType.split('/')[1];
    const imageId = await saveArtifact(context, `Generated image.${extension}`, asset);
    return imageId ? { imageId } : { error: 'The turn ended before the image was saved.' };
  },
);

const speech = defineTool(
  'generate_speech',
  'Speak the supplied script with the configured voice and attach playable audio to the reply.',
  z.strictObject({ text: z.string().trim().min(1).max(4000) }),
  true,
  async (context, { text }) => {
    const selection = (await readMediaDefaults(context.tenantId, context.agentId))?.speech;
    if (!selection) return { error: 'Choose a speech account in Agent defaults.' };
    if (selection.provider === 'groq' && text.length > 200)
      return { error: 'The configured Groq voice accepts scripts of up to 200 characters.' };

    const asset = await generateSpeech(context.tenantId, selection, text, context.signal);
    const name = asset.mimeType === 'audio/wav' ? 'Voice reply.wav' : 'Voice reply.mp3';
    const audioId = await saveArtifact(context, name, asset, text);
    return audioId
      ? { audioId, transcript: text }
      : { error: 'The turn ended before the audio was saved.' };
  },
);

export async function mediaTools(context: ToolContext) {
  const defaults = await readMediaDefaults(context.tenantId, context.agentId);
  const localWorkspace =
    config.TENANCY_MODE === 'local' && context.sources?.kind !== 'repositories';
  return [
    ...fileTools,
    ...(localWorkspace ? [download] : []),
    ...(defaults?.imageGenerationModel ? [image] : []),
    ...(defaults?.speech ? [speech] : []),
  ];
}
