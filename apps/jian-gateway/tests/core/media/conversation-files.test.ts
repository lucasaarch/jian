import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { ChatContentPart } from '../../../src/core/llm/ports.js';
import {
  type ConversationFiles,
  conversationFileTools,
} from '../../../src/core/media/conversation-files.js';
import { LocalCodingWorkspace } from '../../../src/platform/runtime/coding/local-coding-workspace.js';

const scope = { tenantId: 'local', agentId: randomUUID(), conversationId: randomUUID() };
const id = randomUUID();
const bytes = Buffer.from([0, 1, 255, 0]);
const image = {
  id,
  name: 'sample.png',
  origin: 'generated' as const,
  createdAt: new Date().toISOString(),
  mimeType: 'image/png',
  bytes: bytes.length,
  analysis: null,
};
const files: ConversationFiles = {
  async list() {
    return [image];
  },
  async describe(_, file) {
    return file === id ? image : undefined;
  },
  async read(_, file) {
    return file === id ? { ...image, data: bytes.toString('base64') } : undefined;
  },
};

it('inspects binary attachments without serializing bytes into the tool transcript', async () => {
  const parts: ChatContentPart[] = [];
  const tools = conversationFileTools(files, scope, { attach: (part) => parts.push(part) });
  const read = tools.find((t) => t.spec.name === 'read_conversation_file');
  expect(await read?.execute({ id })).toEqual({
    filename: image.name,
    mediaType: image.mimeType,
    attachedForInspection: true,
  });
  expect(parts).toEqual([
    {
      type: 'image',
      filename: image.name,
      mediaType: image.mimeType,
      data: bytes.toString('base64'),
    },
  ]);
  expect(await read?.execute({ id: randomUUID() })).toHaveProperty('error');
  expect(tools.some((t) => t.spec.name === 'download_conversation_file')).toBe(false);
});

it('saves the original bytes only to a new file inside the selected workspace', async () => {
  const root = await mkdtemp(join(tmpdir(), 'jian-files-'));
  const workspace = new LocalCodingWorkspace(root, false);
  try {
    const tools = conversationFileTools(files, scope, {
      workspace: workspace.forConversation(scope.conversationId),
      attach: () => {},
    });
    const download = tools.find((tool) => tool.spec.name === 'download_conversation_file');
    const path = image.name;
    expect(await download?.execute({ id, path })).toMatchObject({ path, bytes: bytes.length });
    expect(await readFile(join(root, path))).toEqual(bytes);
    for (const denied of [path, '../sample.png', '.env']) {
      expect(await download?.execute({ id, path: denied })).toHaveProperty('error');
    }
  } finally {
    await workspace.close();
    await rm(root, { force: true, recursive: true });
  }
});
