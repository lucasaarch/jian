import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { decodeBot } from '../lib/bot/descriptor';
import { useAgentOverlay } from '../lib/stores/agent-overlay';
import { AgentCache } from '../test/agent';
import { profile } from '../test/fixtures';
import { AgentEditDialog } from './agent-edit-dialog';

const gateway = vi.hoisted(() => ({ updateProfile: vi.fn() }));
vi.mock('../lib/query/client', () => ({ panelApi: () => gateway }));

const roots: (() => void)[] = [];
afterEach(() => {
  for (const unmount of roots.splice(0)) act(unmount);
  vi.useRealTimers();
  useAgentOverlay.getState().closeEditor();
  document.body.innerHTML = '';
});

async function render() {
  vi.useFakeTimers();
  useAgentOverlay.getState().openEditor(profile.id);
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const saves: Record<string, unknown>[] = [];
  gateway.updateProfile.mockImplementation(async (_id: string, body: Record<string, unknown>) => {
    saves.push(body);
    return { ...profile, ...body, version: profile.version + 1 };
  });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  roots.push(() => root.unmount());
  await act(async () =>
    root.render(
      <AgentCache profile={profile}>
        <AgentEditDialog />
      </AgentCache>,
    ),
  );

  /** The field a row's title names, as a screen reader finds it. */
  const field = (title: string) =>
    [...document.querySelectorAll('label')].find((item) => item.textContent === title)?.control as
      | HTMLInputElement
      | HTMLTextAreaElement
      | undefined;
  const type = async (title: string, value: string) => {
    const input = field(title);
    if (!input) throw new Error(`No ${title} field`);
    // React tracks the value itself; the native setter is what a keystroke goes through.
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input) as object, 'value')?.set?.call(
      input,
      value,
    );
    await act(async () => input.dispatchEvent(new Event('input', { bubbles: true })));
  };
  const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
  const button = (name: string) =>
    [...document.querySelectorAll('button')].find(
      (item) => item.textContent?.trim() === name || item.getAttribute('aria-label') === name,
    );
  const press = (name: string) => act(async () => button(name)?.click());
  return { saves, type, wait, button, press };
}

it('saves identity in one update from the footer', async () => {
  const { saves, type, wait, press, button } = await render();

  await type('Name', 'Zero Two!');
  expect(document.querySelector('textarea')).toBeNull();
  await wait(1200);

  expect(saves).toEqual([]);
  expect(button('Save')?.closest('footer')).not.toBeNull();
  await press('Save');
  expect(saves).toEqual([
    {
      name: 'Zero Two!',
      expectedVersion: profile.version,
    },
  ]);
  expect(useAgentOverlay.getState().editingId).toBeUndefined();
});

it('discards a draft when canceled and starts with saved values next time', async () => {
  const { saves, type, press, button } = await render();
  expect(document.querySelector('button[aria-label="Close"]')).not.toBeNull();
  expect(button('Cancel')?.closest('footer')).not.toBeNull();

  await type('Name', '');
  expect(button('Save')?.disabled).toBe(true);
  await type('Name', 'Discard this');
  await press('Cancel');
  expect(saves).toEqual([]);

  await act(async () => useAgentOverlay.getState().openEditor(profile.id));
  expect(button('Save')?.disabled).toBe(true);
  expect(document.querySelector('input')?.value).toBe(profile.name);
});

it('edits the avatar in the same dialog as the name', async () => {
  const { saves, press } = await render();
  await press('House');
  await press('Mint body');
  expect(saves).toEqual([]);
  await press('Save');
  expect(saves).toEqual([{ expectedVersion: profile.version, avatar: expect.any(String) }]);
  expect(decodeBot(saves[0]?.avatar as string)).toMatchObject({ shape: 'house', color: 'mint' });
});
