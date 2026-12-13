import { Toaster } from '@jian/ui/toaster';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { type GatewayState, LOCAL_GATEWAY_UNAVAILABLE_HEADER } from '../../../shared/desktop';
import { useGatewayConnection } from '../../hooks/useGatewayConnection';
import { useLocalGatewayIssueStore } from '../../stores/localGatewayIssueStore';
import { AgentPage } from '../chat/AgentPage';
import { Shell } from '../shell/Shell';
import { LocalGatewayToast } from './LocalGatewayToast';

let offline = true;
let finishRestart: (() => void) | undefined;

function createFixtureBridge() {
  let state: GatewayState = 'offline';
  let firstAttempt = true;
  const listeners = new Set<(state: GatewayState) => void>();
  function publish(next: GatewayState) {
    state = next;
    for (const listener of listeners) listener(state);
  }
  return {
    gatewayState: async () => state,
    onGatewayStateChange(listener: (state: GatewayState) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async restartGateway() {
      publish('starting');
      finishRestart = () => {
        finishRestart = undefined;
        if (firstAttempt) {
          firstAttempt = false;
          publish('offline');
        } else {
          offline = false;
          publish('ready');
        }
      };
    },
  };
}

function LocalChat() {
  const [bridge] = useState(createFixtureBridge);
  const { gatewayState, restart } = useGatewayConnection(bridge);
  const [initialStateReported, setInitialStateReported] = useState(false);
  // This story starts with a reported outage, not with the app still reading its first state.
  if (!initialStateReported && gatewayState !== 'connecting') setInitialStateReported(true);
  return (
    <div className="relative h-dvh bg-canvas text-ink">
      <Shell>
        <AgentPage
          gatewayId="local"
          agent={{ id: 'toast-fixture', name: 'Mira', avatar: null, role: null }}
          conversationId="saved-thread"
          composerFocus={0}
          onOpenConversation={() => {}}
        />
      </Shell>
      <Toaster />
      {initialStateReported ? (
        <LocalGatewayToast state={gatewayState} visible restart={restart} />
      ) : null}
    </div>
  );
}

const meta = {
  title: 'Components/Local Gateway Toast',
  component: LocalChat,
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof LocalChat>;
export default meta;

export const RestartsWithoutLeavingChat: StoryObj<typeof meta> = {
  beforeEach: () => {
    const fetchOriginal = window.fetch;
    const prior = useLocalGatewayIssueStore.getState().unavailable;
    offline = true;
    finishRestart = undefined;
    useLocalGatewayIssueStore.setState({ unavailable: false });
    window.fetch = (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init);
      const path = new URL(request.url).pathname;
      if (path.endsWith('/providers')) {
        return Promise.resolve(
          offline
            ? Response.json(
                { error: 'The local gateway is unavailable.' },
                {
                  status: 503,
                  headers: { [LOCAL_GATEWAY_UNAVAILABLE_HEADER]: '1' },
                },
              )
            : Response.json([
                { id: 'account', provider: 'openai', active: true, label: 'Example' },
              ]),
        );
      }
      if (path.endsWith('/llm/models'))
        return Promise.resolve(Response.json([{ id: 'fixture', displayName: 'Fixture model' }]));
      if (/\/agents\/[^/]+\/defaults$/.test(path))
        return Promise.resolve(Response.json({ effective: {}, overrides: {}, inherited: {} }));
      if (path.endsWith('/settings/defaults')) return Promise.resolve(Response.json({}));
      if (path.endsWith('/conversations')) return Promise.resolve(Response.json([]));
      if (path.endsWith('/conversations/saved-thread')) {
        return Promise.resolve(
          Response.json([
            {
              id: 'last-reply',
              role: 'assistant',
              createdAt: '2026-09-02T10:00:00.000Z',
              content: 'A saved reply.',
            },
          ]),
        );
      }
      return fetchOriginal(input, init);
    };
    return () => {
      finishRestart = undefined;
      window.fetch = fetchOriginal;
      useLocalGatewayIssueStore.setState({ unavailable: prior });
    };
  },
  play: async ({ canvas }) => {
    const notifications = within(canvas.getByRole('region', { name: /Notifications/ }));
    await waitFor(() => expect(notifications.getByText('Local gateway unavailable')).toBeVisible());
    const composer = within(canvas.getByRole('region', { name: 'Conversation composer' }));
    await expect(composer.queryByRole('alert')).not.toBeInTheDocument();
    const input = composer.getByRole('textbox', { name: 'Message Mira' });
    await userEvent.type(input, 'Keep this draft');
    const restart = notifications.getByRole('button', { name: 'Restart gateway' });
    const title = notifications.getByText('Local gateway unavailable');
    await expect(restart.getBoundingClientRect().left).toBeGreaterThan(
      title.getBoundingClientRect().left,
    );
    await userEvent.click(restart);
    await expect(
      await notifications.findByRole('button', { name: 'Restarting gateway' }),
    ).toBeDisabled();
    await waitFor(() => expect(finishRestart).toBeDefined());
    finishRestart?.();
    await waitFor(() =>
      expect(notifications.getByText('Could not restart local gateway')).toBeVisible(),
    );
    await userEvent.click(notifications.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(finishRestart).toBeDefined());
    finishRestart?.();
    await waitFor(() => expect(notifications.getByText('Local gateway restarted')).toBeVisible());
    await waitFor(() =>
      expect(composer.getByRole('button', { name: 'Send message' })).toBeEnabled(),
    );
    await expect(input).toHaveValue('Keep this draft');
    await expect(canvas.getByText('A saved reply.')).toBeVisible();
  },
};
