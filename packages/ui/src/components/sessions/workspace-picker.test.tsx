import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MotionGlobalConfig } from 'motion/react';
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { keys } from '../../lib/query/keys';
import { type ThisMachine, ThisMachineProvider } from '../../lib/this-machine';
import { PlacePicker } from './workspace-picker';

const here = (fields: Partial<ThisMachine> = {}): ThisMachine => ({
  pickFolder: vi.fn(async () => '/work/atlas'),
  machineId: 'this-machine',
  ownGateway: false,
  ...fields,
});

const roots: (() => void)[] = [];
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  MotionGlobalConfig.skipAnimations = true;
});
afterEach(() => {
  for (const unmount of roots.splice(0)) act(unmount);
  MotionGlobalConfig.skipAnimations = false;
  document.body.innerHTML = '';
});

async function show({
  mode = 'server',
  machine,
}: {
  mode?: 'server' | 'local';
  machine?: ThisMachine;
}) {
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Number.POSITIVE_INFINITY, retry: false } },
  });
  client.setQueryData(keys.gateway, { status: 'ok', version: '1.0.0', mode });
  client.setQueryData(keys.remoteMachines, [
    { id: 'this-machine', name: 'This one', online: true },
    { id: 'studio', name: 'Studio', online: true },
    { id: 'sleeping', name: 'Sleeping', online: false },
  ]);
  const seen: { choice?: string | undefined } = {};
  function Both() {
    const [choice, setChoice] = useState<string>();
    seen.choice = choice;
    return (
      <ThisMachineProvider value={machine}>
        <PlacePicker machineId={choice} onChange={setChoice} />
      </ThisMachineProvider>
    );
  }
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  roots.push(() => root.unmount());
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <Both />
      </QueryClientProvider>,
    ),
  );
  const button = (name: string) =>
    // The last: an open list comes after the trigger that shares its words, as Cloud does.
    [...document.querySelectorAll<HTMLButtonElement>('button')].findLast(
      (item) => item.textContent?.trim() === name || item.getAttribute('aria-label') === name,
    );
  const press = async (name: string) => {
    const found = button(name);
    if (!found) throw new Error(`No button ${name}`);
    await act(async () => found.click());
  };
  return { seen, button, press };
}

it('lets the owner choose a machine without choosing a project or folder', async () => {
  const machine = here();
  const view = await show({ machine });
  expect(view.button('Project')).toBeUndefined();
  await view.press('Local');
  expect(view.button('Studio')).toBeDefined();
  expect(view.button('Sleeping')).toBeUndefined();
  expect(view.button('This one')).toBeUndefined();
  await view.press('This Machine');
  expect(machine.pickFolder).not.toHaveBeenCalled();
  expect(view.seen.choice).toBe(machine.machineId);
  await view.press('Local');
  await view.press('Remote Gateway');
  expect(view.seen.choice).toBeUndefined();
});
it('needs no machine picker on the local gateway', async () => {
  const view = await show({ mode: 'local' });
  expect(view.button('Local')).toBeUndefined();
});
