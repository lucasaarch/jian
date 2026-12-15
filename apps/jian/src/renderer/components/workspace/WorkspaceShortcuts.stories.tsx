import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { useWorkspaceShell } from '../../hooks/workspace/useWorkspaceShell';
import { mac } from '../../lib/window/platform';
import { useGatewaysStore } from '../../stores/gatewaysStore';
import { useShellStore } from '../../stores/shellStore';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { Shell } from '../shell/Shell';
import { WorkspaceContent } from './WorkspaceContent';
import { WorkspacePages } from './WorkspacePages';
import { WorkspaceSidebar } from './WorkspaceSidebar';

function Workspace() {
  const model = useWorkspaceShell(true);
  return (
    <div className="h-dvh">
      <Shell>
        <WorkspaceSidebar
          navigation={model.navigation}
          agentList={{ ...model.agentList, onCreate: () => {} }}
          newChat={model.newChat}
        />
        <WorkspacePages view={model.pageView}>
          <WorkspaceContent model={model} />
        </WorkspacePages>
      </Shell>
    </div>
  );
}

const meta = {
  title: 'Components/Workspace Shortcuts',
  component: Workspace,
  parameters: { layout: 'fullscreen' },
  beforeEach() {
    const originalFetch = window.fetch;
    const gateways = useGatewaysStore.getState().gateways;
    const { lastAgent, selection, preferences, restoreLastConversation } =
      useWorkspaceStore.getState();
    const { sidebarOpen, sidebarWidth } = useShellStore.getState();
    const gatewayId = 'shortcut-fixture';
    const agentId = 'mira';
    const threadId = 'weekly-notes';
    const createdAt = '2026-12-01T00:00:00Z';
    const prefix = `/gateways/${gatewayId}/v1`;
    useShellStore.setState({ sidebarOpen: true, sidebarWidth: null });
    useGatewaysStore
      .getState()
      .setConnections([{ id: gatewayId, name: 'Fixture gateway', kind: 'local' }]);
    useGatewaysStore.getState().setStatus(gatewayId, 'connected');
    useWorkspaceStore.setState({
      selection: null,
      lastAgent: { gatewayId, agentId },
      preferences: { [gatewayId]: { [agentId]: { lastConversationId: threadId } } },
      restoreLastConversation: true,
    });
    window.fetch = async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init);
      const path = new URL(request.url).pathname;
      if (!path.startsWith(prefix)) return originalFetch(input, init);
      switch (path.slice(prefix.length)) {
        case '/agents':
          return Response.json([
            { id: 'ari', name: 'Ari', archived: false, avatar: null, role: null },
            {
              id: agentId,
              name: 'Mira',
              archived: false,
              avatar: null,
              role: null,
            },
          ]);
        case '/providers':
          return Response.json([]);
        case `/agents/${agentId}/defaults`:
          return Response.json({ effective: {}, overrides: {}, inherited: {} });
        case '/settings/defaults':
          return Response.json({ conversationModel: null });
        case `/llm/agents/${agentId}/conversations`:
          return Response.json([
            { id: threadId, title: 'Weekly notes', createdAt, status: 'idle', archived: false },
          ]);
        case `/llm/agents/${agentId}/conversations/${threadId}`:
          return Response.json([
            { id: 'hello', role: 'assistant', content: 'Notes from the meeting.', createdAt },
          ]);
        default:
          return new Response(null, { status: 404 });
      }
    };
    return () => {
      window.fetch = originalFetch;
      useWorkspaceStore.setState({ lastAgent, selection, preferences, restoreLastConversation });
      useGatewaysStore.setState({ gateways });
      useShellStore.setState({ sidebarOpen, sidebarWidth });
    };
  },
} satisfies Meta<typeof Workspace>;

export default meta;

export const SwitchPlacesAndStartAThread: StoryObj<typeof meta> = {
  play: async ({ canvas }) => {
    const modifier = mac ? 'Meta' : 'Control';
    const press = (key: string) => userEvent.keyboard(`{${modifier}>}${key}{/${modifier}}`);
    await expect(
      await canvas.findByText('Notes from the meeting.', {}, { timeout: 3_000 }),
    ).toBeInTheDocument();
    const places = within(canvas.getByRole('navigation', { name: 'Places' }));
    for (const [key, name, heading] of [
      ['2', 'Artifacts', 'Artifacts'],
      ['3', 'Customize', 'Plugins'],
      ['4', 'Settings', 'General'],
    ] as const) {
      await press(key);
      await expect(
        await canvas.findByRole('heading', { name: heading, level: 1 }, { timeout: 3_000 }),
      ).toBeInTheDocument();
      await expect(places.getByRole('button', { name })).toHaveAttribute('aria-current', 'page');
    }
    await press('1');
    await expect(
      await canvas.findByText('Notes from the meeting.', {}, { timeout: 3_000 }),
    ).toBeInTheDocument();
    await expect(places.getByRole('button', { name: 'Agents' })).toHaveAttribute(
      'aria-current',
      'page',
    );

    await userEvent.click(canvas.getByRole('button', { name: 'Hide sidebar' }));
    await press('2');
    await expect(
      await canvas.findByRole('heading', { name: 'Artifacts' }, { timeout: 3_000 }),
    ).toBeInTheDocument();
    await press('n');
    const composer = await canvas.findByRole('textbox', { name: 'Message Mira' });
    await waitFor(() => expect(composer).toHaveFocus());
    await expect(composer).toHaveValue('');
    const introduction = canvas.getByRole('region', { name: 'Agent introduction' });
    await waitFor(() =>
      expect(introduction.closest('[style*="opacity"]')).toHaveStyle({ opacity: '1' }),
    );
    await expect(canvas.queryByText('Notes from the meeting.')).not.toBeInTheDocument();
    composer.blur();
    await press('n');
    await waitFor(() => expect(composer).toHaveFocus());
  },
};
