import type { ListAgentsResponse, ListConversationsResponse } from '@jian/protocol';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, screen, userEvent, waitFor, within } from 'storybook/test';
import { useWorkspaceShell } from '../../hooks/workspace/useWorkspaceShell';
import { mac } from '../../lib/window/platform';
import { useCommandPaletteStore } from '../../stores/commandPaletteStore';
import { clearConversationPins, toggleConversationPin } from '../../stores/conversationPinsStore';
import { useGatewaysStore } from '../../stores/gatewaysStore';
import { useShellStore } from '../../stores/shellStore';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { Shell } from '../shell/Shell';
import { Sidebar } from '../shell/slots';
import {
  useWorkspacePalettes,
  WorkspacePalettes,
  WorkspaceSearchButton,
} from './WorkspacePalettes';

function Workspace() {
  const model = useWorkspaceShell(true);
  const palette = useWorkspacePalettes();
  return (
    <div className="h-dvh">
      <Shell sidebarAction={<WorkspaceSearchButton palette={palette} />}>
        <Sidebar>Threads</Sidebar>
        <WorkspacePalettes model={model} palette={palette} />
        <output aria-label="Destination">{model.view}</output>
      </Shell>
    </div>
  );
}

const meta = {
  title: 'Components/Workspace Palettes',
  component: Workspace,
  parameters: { layout: 'fullscreen' },
  beforeEach() {
    const gateways = useGatewaysStore.getState().gateways;
    const sidebarOpen = useShellStore.getState().sidebarOpen;
    const { favorites, recent } = useCommandPaletteStore.getState();
    const { selection, lastAgent, preferences } = useWorkspaceStore.getState();
    const fetch = window.fetch;
    useGatewaysStore
      .getState()
      .setConnections([{ kind: 'remote', id: 'fixture-palette', name: 'Studio gateway' }]);
    useGatewaysStore.getState().setStatus('fixture-palette', 'connected');
    useWorkspaceStore.setState({ selection: null, lastAgent: null, preferences: {} });
    useShellStore.setState({ sidebarOpen: true });
    useCommandPaletteStore.setState({ favorites: [], recent: [] });
    clearConversationPins('fixture-palette', 'mira');
    window.fetch = async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init);
      const path = new URL(request.url).pathname;
      if (path.endsWith('/fixture-palette/v1/agents'))
        return Response.json([
          {
            id: 'mira',
            name: 'Mira',
            role: 'developer',
            avatar: null,
            instructions: '',
            archived: false,
            createdAt: '2026-12-01T00:00:00Z',
            updatedAt: '2026-12-01T00:00:00Z',
          },
        ] satisfies ListAgentsResponse);
      if (path.endsWith('/fixture-palette/v1/llm/agents/mira/conversations'))
        return Response.json([
          {
            id: 'design',
            title: 'Revisão de design',
            createdAt: '2026-12-01T00:00:00Z',
            status: 'done',
            archived: false,
          },
          {
            id: 'spring',
            title: 'Spring plans',
            createdAt: '2026-12-01T00:00:00Z',
            lastCompletedAt: '2026-12-03T00:00:00Z',
            status: 'done',
            archived: false,
          },
          ...Array.from({ length: 5 }, (_, index) => ({
            id: `draft-${index + 1}`,
            title: `Draft ${index + 1}`,
            createdAt: new Date(Date.UTC(2026, 10, index + 1)).toISOString(),
            status: 'idle' as const,
            archived: false,
          })),
        ] satisfies ListConversationsResponse);
      return fetch(input, init);
    };
    return () => {
      window.fetch = fetch;
      useGatewaysStore.setState({ gateways });
      useWorkspaceStore.setState({ selection, lastAgent, preferences });
      useShellStore.setState({ sidebarOpen });
      useCommandPaletteStore.setState({ favorites, recent });
      clearConversationPins('fixture-palette', 'mira');
    };
  },
} satisfies Meta<typeof Workspace>;

export default meta;

export const Keyboard: StoryObj<typeof meta> = {
  play: async ({ canvas }) => {
    const modifier = mac ? 'Meta' : 'Control';
    await userEvent.keyboard(`{${modifier}>}{Shift>}P{/Shift}{/${modifier}}`);
    const commandDialog = await screen.findByRole('dialog', { name: 'Command palette' });
    const commands = within(commandDialog);
    const command = commands.getByRole('combobox', { name: 'Command palette' });
    await waitFor(() => expect(command).toHaveFocus());
    await expect(commands.queryAllByRole('option')).toHaveLength(0);
    await waitFor(() =>
      expect(commands.getByText('No favorite or recent commands yet.')).toBeVisible(),
    );
    await userEvent.type(command, 'theme');
    await expect(commands.getByRole('option', { name: 'Use system theme' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await userEvent.keyboard('{ArrowDown}');
    await expect(commands.getByRole('option', { name: 'Use light theme' })).toHaveAttribute(
      'aria-selected',
      'true',
    );

    await userEvent.keyboard(`{${modifier}>}k{/${modifier}}`);
    const searchDialog = await screen.findByRole('dialog', { name: 'Search palette' });
    const search = within(searchDialog);
    const input = search.getByRole('combobox', { name: 'Search palette' });
    await waitFor(() => expect(input).toHaveFocus());
    await expect(input).toHaveValue('');
    await waitFor(() => expect(search.getByText('Recent threads')).toBeVisible());
    await expect(search.getAllByRole('option')).toHaveLength(5);
    await userEvent.type(input, 'revisao');
    await expect(
      await search.findByRole('option', { name: /Revisão de design.*Mira.*Studio gateway/ }),
    ).toBeVisible();
    await waitFor(() => expect(search.getByText('Threads', { exact: true })).toBeVisible());
    await userEvent.keyboard('{Enter}');
    await waitFor(() =>
      expect(canvas.getByRole('status', { name: 'Destination' })).toHaveTextContent(
        'agent:fixture-palette:mira:design',
      ),
    );
    await expect(searchDialog).not.toBeInTheDocument();

    const searchButton = canvas.getByRole('button', { name: 'Open search' });
    const sidebarButton = canvas.getByRole('button', { name: 'Hide sidebar' });
    const searchBounds = searchButton.getBoundingClientRect();
    const sidebarBounds = sidebarButton.getBoundingClientRect();
    await expect(sidebarBounds.top).toBe(searchBounds.top);
    await expect(sidebarBounds.left - searchBounds.right).toBe(8);
    await userEvent.click(sidebarButton);
    await expect(canvas.getByRole('button', { name: 'Show sidebar' })).toBeVisible();
    await userEvent.click(searchButton);
    const reopened = await screen.findByRole('dialog', { name: 'Search palette' });
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(reopened).not.toBeInTheDocument());
    await expect(canvas.getByRole('button', { name: 'Open search' })).toHaveFocus();

    await userEvent.keyboard(`{${modifier}>}{Shift>}P{/Shift}{/${modifier}}`);
    const second = within(await screen.findByRole('dialog', { name: 'Command palette' }));
    await userEvent.type(second.getByRole('combobox'), 'notifications');
    await userEvent.keyboard('{Enter}');
    await waitFor(() =>
      expect(canvas.getByRole('status', { name: 'Destination' })).toHaveTextContent(
        'settings:general',
      ),
    );
  },
};

export const FavoritesAndPinnedThreads: StoryObj<typeof meta> = {
  beforeEach() {
    toggleConversationPin('fixture-palette', 'mira', 'design');
    const { remember } = useCommandPaletteStore.getState();
    for (const id of [
      'artifacts',
      'home',
      'customize:skills',
      'customize:plugins',
      'settings:machines',
      'settings:defaults',
      'settings:providers',
    ]) {
      remember(id);
    }
  },
  play: async ({ canvas }) => {
    const modifier = mac ? 'Meta' : 'Control';
    const openCommands = () => userEvent.keyboard(`{${modifier}>}{Shift>}P{/Shift}{/${modifier}}`);
    await openCommands();
    const dialog = await screen.findByRole('dialog', { name: 'Command palette' });
    const commands = within(dialog);
    const input = commands.getByRole('combobox');
    await expect(commands.getAllByRole('option')).toHaveLength(5);
    const provider = commands.getByRole('option', { name: 'Providers Settings' });
    await userEvent.hover(provider);
    if (!provider.parentElement) throw new Error('Expected a command row.');
    const row = within(provider.parentElement);
    await waitFor(() => expect(row.getByText('Settings')).not.toBeVisible());
    await userEvent.click(row.getByTitle('Add to favorites'));
    await expect(dialog).toBeInTheDocument();
    await expect(input).toHaveFocus();
    await waitFor(() => expect(commands.getByText('Favorites')).toBeVisible());
    await expect(commands.getAllByRole('option')).toHaveLength(6);
    await expect(commands.getAllByRole('option')[0]).toHaveTextContent('Providers');
    await expect(commands.getAllByRole('option', { name: /^Providers/ })).toHaveLength(1);

    await userEvent.type(input, 'notifications');
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    await expect(canvas.getByRole('status', { name: 'Destination' })).toHaveTextContent(
      'settings:general',
    );
    await openCommands();
    const reopened = within(await screen.findByRole('dialog', { name: 'Command palette' }));
    const options = reopened.getAllByRole('option');
    await expect(options[0]).toHaveTextContent('Providers');
    await expect(options[1]).toHaveTextContent('General');
    await expect(options).toHaveLength(6);

    await userEvent.keyboard(`{${modifier}>}k{/${modifier}}`);
    const search = within(await screen.findByRole('dialog', { name: 'Search palette' }));
    await waitFor(() => expect(search.getByText('Pinned threads')).toBeVisible());
    await waitFor(() => expect(search.getByText('Recent threads')).toBeVisible());
    const threads = search.getAllByRole('option');
    await expect(threads).toHaveLength(6);
    await expect(threads[0]).toHaveTextContent('Revisão de design');
    await expect(threads[1]).toHaveTextContent('Spring plans');
    await expect(search.getAllByRole('option', { name: /^Revisão de design/ })).toHaveLength(1);
    await expect(search.queryByRole('option', { name: /^Draft 1/ })).not.toBeInTheDocument();
    await userEvent.type(search.getByRole('combobox'), 'spring');
    await expect(await search.findByRole('option', { name: /^Spring plans/ })).toBeVisible();
  },
};

export const ScrollableResults: StoryObj<typeof meta> = {
  beforeEach() {
    useCommandPaletteStore.setState({
      favorites: [
        'new-chat',
        'sidebar',
        'theme:system',
        'theme:light',
        'theme:dark',
        'home',
        'artifacts',
        'customize:plugins',
        'customize:skills',
        'settings:general',
        'settings:defaults',
        'settings:providers',
        'settings:machines',
      ],
    });
  },
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Open search' }));
    const search = await screen.findByRole('dialog', { name: 'Search palette' });
    const controls = within(search);
    await userEvent.click(controls.getByRole('button', { name: /^Commands/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Command palette' });
    const command = within(dialog);
    await waitFor(() => expect(command.getAllByRole('option')).toHaveLength(13));
    const footer = command.getByRole('button', { name: /^Search/ });
    const scroller = command.getByRole('listbox').parentElement;
    if (!scroller) throw new Error('Expected a scroll area for results.');
    await expect(scroller.scrollHeight).toBeGreaterThan(scroller.clientHeight);
    scroller.scrollTop = scroller.scrollHeight;
    await waitFor(() => expect(footer).toBeVisible());
    await expect(footer.getBoundingClientRect().bottom).toBeLessThan(window.innerHeight);
  },
};
