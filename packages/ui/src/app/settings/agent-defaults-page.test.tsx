import { QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { GatewayApi, ModelDefaults } from '../../lib/api';
import { keys } from '../../lib/query/keys';
import { SettingsApi } from '../../lib/query/settings-api';
import { agentClient } from '../../test/agent';
import { profile } from '../../test/fixtures';
import { AgentDefaultsPage } from './agent-defaults-page';

it('only saves edited agent fields on Save defaults and can restore inheritance', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const patchAgentDefaults = vi.fn(async (_id: string, patch: { values: object }) => patch.values);
  const api = {
    patchAgentDefaults,
    webSearch: async () => ({ configured: true, provider: 'brave' }),
    liveCallDefaults: async () => ({ mode: 'ask' }),
  } as unknown as GatewayApi;
  const client = agentClient({
    profile,
    slices: {
      providers: [],
      providerAccounts: [],
      modelDefaults: { image: 'disabled' } as ModelDefaults,
    },
  });
  client.setQueryData(['defaults', 'search'], { configured: true, provider: 'brave' });
  client.setQueryData(['defaults', 'live'], { mode: 'ask' });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const click = async (label: string) => {
    const button = [...host.querySelectorAll('button')].find(
      (el) => (el.getAttribute('aria-label') ?? el.textContent) === label,
    );
    expect(button).toBeDefined();
    await act(async () => {
      button?.click();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
  };
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <SettingsApi.Provider value={api}>
            <AgentDefaultsPage profileId={profile.id} />
          </SettingsApi.Provider>
        </QueryClientProvider>,
      ),
    );
    await click('Override Learning model');
    await click('Save defaults');
    expect(patchAgentDefaults).toHaveBeenCalledWith(profile.id, {
      values: { learning: null },
      inherit: [],
    });
    await click('Use gateway default for Learning model');
    await click('Save defaults');
    expect(patchAgentDefaults).toHaveBeenLastCalledWith(profile.id, {
      values: {},
      inherit: ['learning'],
    });
    patchAgentDefaults.mockClear();
    await click('Override Image generation model');
    expect(patchAgentDefaults).not.toHaveBeenCalled();
    await click('Save defaults');
    expect(client.getQueryData(keys.agentDefaults(profile.id))).toEqual({ image: 'disabled' });
    await click('Use gateway default for Image generation model');
    await click('Save defaults');
    expect(patchAgentDefaults).toHaveBeenLastCalledWith(profile.id, {
      values: {},
      inherit: ['image'],
    });
    expect(client.getQueryData(keys.agentDefaults(profile.id))).toEqual({});
  } finally {
    act(() => root.unmount());
    host.remove();
    client.clear();
  }
});
