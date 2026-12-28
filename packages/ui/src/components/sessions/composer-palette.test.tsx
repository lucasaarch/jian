import { QueryClient } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { GatewayApi } from '../../lib/api';
import { mentions } from './chat-composer';
import { Composer } from './composer';
import type { ComposerCommands } from './composer-palette';
import type { ModelEntry } from './model-menu';

let root: Root;
let host: HTMLDivElement;
let input: HTMLTextAreaElement;
const select = vi.fn();
const send = vi.fn();
const model: ModelEntry = {
  provider: 'Atlas',
  name: 'Large',
  modelId: 'large',
  providerId: 'atlas',
  fast: true,
  efforts: ['low', 'high'],
};
const commands: ComposerCommands = {
  newChat: vi.fn(),
  current: model,
  value: { providerId: 'atlas', modelId: 'large', reasoningEffort: 'high' },
  entries: [model, { ...model, name: 'Mini', modelId: 'mini', fast: false, efforts: [] }],
  busy: false,
  select,
  skills: async () => [{ name: 'design-system', description: 'Review layout' }],
};
beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root.render(
      <Composer name="Atlas" send={send} upload={vi.fn()} onSent={vi.fn()} commands={commands} />,
    ),
  );
  input = host.querySelector('textarea') as HTMLTextAreaElement;
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllMocks();
});
const type = (text: string, at = text.length) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(input, text);
    input.setSelectionRange(at, at);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
const key = (key: string) =>
  act(async () => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  });

it.each(['/', '/model mi', '/effort lo', 'Use $de'])(
  'keeps %s open when focus moves elsewhere',
  async (text) => {
    const outside = document.createElement('button');
    host.append(outside);
    await act(async () => input.focus());
    await type(text);
    const active = input.getAttribute('aria-activedescendant');
    expect(active).toBeTruthy();
    await act(async () => outside.focus());
    expect(document.activeElement).toBe(outside);
    expect(input.getAttribute('aria-activedescendant')).toBe(active);
    await act(async () => input.focus());
    await type('');
    expect(input.hasAttribute('aria-controls')).toBe(false);
  },
);

it('filters models and drops settings the chosen model cannot use', async () => {
  await type('/');
  await key('ArrowDown');
  await key('Tab');
  expect(input.value).toBe('/model ');
  await type('/model mini');
  await key('Enter');
  expect(select).toHaveBeenCalledWith({ providerId: 'atlas', modelId: 'mini' }, 'model');
  expect(input.value).toBe('');
  expect(send).not.toHaveBeenCalled();
});
it('cycles to fast and filters effort by the current model', async () => {
  await type('/');
  await key('ArrowUp');
  await key('ArrowUp');
  await key('Enter');
  expect(select).toHaveBeenCalledWith({ ...commands.value, fast: true }, 'effort');
  await type('/effort lo');
  await key('Tab');
  expect(select).toHaveBeenCalledWith({ ...commands.value, reasoningEffort: 'low' }, 'effort');
});
it('completes a skill at the caret without replacing the message', async () => {
  await type('Use $de here', 7);
  await key('Tab');
  expect(input.value).toBe('Use $design-system here');
  expect(send).not.toHaveBeenCalled();
});
it('leaves the topic for compaction and lets Escape dismiss a suggestion', async () => {
  await type('/co');
  await key('Tab');
  expect(input.value).toBe('/compact ');
  await type('/compact open questions');
  await key('Enter');
  expect(send).toHaveBeenCalledWith('/compact open questions', []);
  await type('/fast');
  await key('Escape');
  expect(input.hasAttribute('aria-controls')).toBe(false);
  expect(select).not.toHaveBeenCalled();
});
it('offers enabled names once and limits local suggestions to the latest workspace in this chat', async () => {
  const client = new QueryClient();
  const workspace = (name: string, startedAt: string) => ({
    toolName: 'use_workspace',
    status: 'done',
    startedAt,
    output: JSON.stringify({
      root: '/repo',
      skillFiles: [`/repo/.agents/skills/${name}/SKILL.md`],
    }),
  });
  client.setQueryData(['history', 'atlas', 'chat'], {
    tools: [['run', [workspace('earlier', '01'), workspace('local', '02')]]],
  });
  const api = {
    skills: async () => [
      { name: 'private', enabled: false },
      { name: 'review', enabled: true },
    ],
    builtinSkills: async () => [
      { name: 'review', enabled: true },
      { name: 'builtin', enabled: true },
    ],
  } as unknown as GatewayApi;
  expect((await mentions(client, api, 'atlas', 'chat')).map((item) => item.name)).toEqual([
    'review',
    'builtin',
    'local',
  ]);
  expect((await mentions(client, api, 'atlas', 'other')).map((item) => item.name)).toEqual([
    'review',
    'builtin',
  ]);
  client.clear();
});
