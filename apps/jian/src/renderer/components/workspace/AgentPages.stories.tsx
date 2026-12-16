import type { GetAgentMemoryResponse } from '@jian/protocol';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fireEvent, screen, waitFor, within } from 'storybook/test';
import { useWorkspaceShell } from '../../hooks/workspace/useWorkspaceShell';
import { useGatewaysStore } from '../../stores/gatewaysStore';
import { useShellStore } from '../../stores/shellStore';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { HistoryButtons } from '../shell/HistoryButtons';
import { Shell } from '../shell/Shell';
import { ToolbarItem } from '../shell/slots';
import { Page } from '../ui/Page';
import { WorkspaceContent } from './WorkspaceContent';
import { WorkspacePages } from './WorkspacePages';
import { WorkspaceSidebar } from './WorkspaceSidebar';

const gatewayId = 'agent-pages';
const agentId = 'basil';
const defaults = {
  conversationModel: null,
  webSearchProvider: null,
  imageGenerationModel: null,
  audioAccountId: null,
  liveVoice: { provider: 'xai', accountId: 'voice-api' },
  speech: { provider: 'xai', accountId: 'voice-api', voiceId: 'eve' },
};
const agentPath = `/v1/agents/${agentId}`;

function AgentPagesExample() {
  const model = useWorkspaceShell(true);
  return (
    <div className="h-dvh bg-canvas text-ink">
      <Shell>
        <ToolbarItem placement="navigation">
          <HistoryButtons navigation={model.navigation} />
        </ToolbarItem>
        <WorkspaceSidebar
          navigation={model.navigation}
          agentList={{ ...model.agentList, onCreate: () => {} }}
        />
        <WorkspacePages view={model.pageView}>
          {model.navigation.place.kind === 'agent-page' ? (
            <WorkspaceContent model={model} />
          ) : (
            <Page title="Chat" />
          )}
        </WorkspacePages>
      </Shell>
    </div>
  );
}

const meta = {
  title: 'Components/Agent pages',
  component: AgentPagesExample,
  parameters: { layout: 'fullscreen' },
  beforeEach: () => {
    const priorShell = useShellStore.getState();
    const priorWorkspace = useWorkspaceStore.getState();
    const gateways = useGatewaysStore.getState().gateways;
    useShellStore.setState({
      sidebarOpen: true,
      inspectorOpen: false,
      sidebarWidth: null,
      inspectorWidth: null,
    });
    useWorkspaceStore.setState({ lastAgent: null, selection: null, preferences: {} });
    useGatewaysStore
      .getState()
      .setConnections([{ id: gatewayId, kind: 'local', name: 'This device' }]);
    const fetch = window.fetch;
    const prefix = `/gateways/${gatewayId}`;
    const updatedAt = '2026-09-01T12:00:00.000Z';
    const memory = (key: string, content: string, flash = false): GetAgentMemoryResponse => ({
      key,
      content,
      expiresAt: flash ? new Date(Date.now() + 3_600_000).toISOString() : null,
      updatedAt,
      sourceConversationId: null,
      links: [],
    });
    const records = new Map([
      ['trail-plan', memory('trail-plan', '# Trail plan', true)],
      ['club-preferences', memory('club-preferences', '**Green tea** after meetings.')],
    ]);
    window.fetch = async (input, options) => {
      const request = input instanceof Request ? input : new Request(input, options);
      const url = new URL(request.url);
      if (!url.pathname.startsWith(prefix)) return fetch(input, options);
      const path = url.pathname.slice(prefix.length);
      if (path === '/v1/agents')
        return Response.json([{ id: agentId, name: 'Basil', archived: false }]);
      if (path === '/v1/providers')
        return Response.json([
          { id: 'voice-api', provider: 'xai', label: 'Voice API', active: true, mode: 'api' },
        ]);
      if (path === '/v1/media/voices')
        return Response.json([
          { id: 'eve', label: 'Eve' },
          { id: 'rex', label: 'Rex' },
          { id: 'liora', label: 'Liora' },
        ]);
      if (path === '/v1/media/live/options')
        return Response.json({
          voices: { openai: [], google: [] },
          languages: [{ id: 'pt-BR', label: 'Brazilian Portuguese' }],
        });
      if (path === '/v1/web-search') return Response.json({ providers: [] });
      if (path === `${agentPath}/defaults`) {
        const patch = request.method === 'PATCH' ? await request.json() : undefined;
        if (patch)
          expect(patch).toEqual({
            inherit: [],
            values:
              'liveVoice' in patch.values
                ? {
                    liveVoice:
                      patch.values.liveVoice === null
                        ? null
                        : patch.values.liveVoice.disabled
                          ? { disabled: true }
                          : { ...defaults.liveVoice, voiceId: 'liora', language: 'pt-BR' },
                  }
                : { speech: { ...defaults.speech, voiceId: 'rex' } },
          });
        return Response.json({
          inherited: defaults,
          overrides: patch?.values ?? {},
          effective: { ...defaults, ...patch?.values },
        });
      }
      if (path === `${agentPath}/memories`) {
        const kind = url.searchParams.get('kind');
        const query = url.searchParams.get('query') || '';
        const items = [...records.values()].filter(
          (value) =>
            (value.expiresAt ? kind !== 'permanent' : kind !== 'flash') &&
            `${value.key} ${value.content}`.toLowerCase().includes(query.toLowerCase()),
        );
        return Response.json({ items, nextOffset: null });
      }
      if (path.startsWith(`${agentPath}/memories/`)) {
        const key = decodeURIComponent(path.split('/').at(-1) ?? '');
        const current = records.get(key);
        if (request.method === 'PUT') {
          const body = await request.json();
          if (body.mode === 'create' && current)
            return Response.json(
              { error: 'A memory with this key already exists.' },
              { status: 409 },
            );
          if (body.mode === 'update' && !current)
            return Response.json({ error: 'Memory not found.' }, { status: 404 });
          const value = memory(key, body.content, body.flash ?? Boolean(current?.expiresAt));
          records.set(key, value);
          return Response.json(value);
        }
        if (request.method === 'DELETE') {
          records.delete(key);
          return new Response(null, { status: 204 });
        }
        return current
          ? Response.json(current)
          : Response.json({ error: 'Memory not found.' }, { status: 404 });
      }
      return Response.json([]);
    };
    return () => {
      window.fetch = fetch;
      useGatewaysStore.setState({ gateways });
      useShellStore.setState(priorShell);
      useWorkspaceStore.setState(priorWorkspace);
    };
  },
} satisfies Meta<typeof AgentPagesExample>;

export default meta;

type Story = StoryObj<typeof meta>;

function waitForSelectClose() {
  return waitFor(() => {
    expect(screen.queryAllByRole('listbox', { hidden: true })).toHaveLength(0);
  });
}

export const DefaultsInChatArea: Story = {
  play: async ({ userEvent }) => {
    fireEvent.click(await screen.findByLabelText('Actions for Basil'));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Agent defaults' }));
    const content = within(screen.getByRole('region', { name: 'Content' }));
    await waitFor(
      () => expect(content.getByRole('heading', { name: 'Agent defaults' })).toBeVisible(),
      { timeout: 4000 },
    );
    const crumb = await screen.findByRole('navigation', { name: 'Breadcrumb' });
    await userEvent.click(await content.findByRole('button', { name: 'Override Voice replies' }));
    await userEvent.click(
      content.getByRole('button', { name: 'Use gateway default for Voice replies' }),
    );
    await expect(content.queryByRole('combobox', { name: /^Voice:/ })).not.toBeInTheDocument();
    await userEvent.click(content.getByRole('button', { name: 'Override Voice replies' }));
    await userEvent.click(await content.findByRole('combobox', { name: 'Voice: Eve' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Rex' }));
    await waitForSelectClose();
    const save = content.getByRole('button', { name: 'Save defaults' });
    await userEvent.click(save);
    await waitFor(() =>
      expect(content.getByRole('button', { name: 'Save defaults' })).toBeDisabled(),
    );
    await userEvent.click(within(crumb).getByRole('button', { name: 'Basil' }));
    await waitFor(() => {
      const chat = content.getByRole('heading', { name: 'Chat' });
      expect(chat).toBeVisible();
    });
  },
};

export const LiveCallDefaults: Story = {
  play: async ({ userEvent }) => {
    fireEvent.click(await screen.findByLabelText('Actions for Basil'));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Agent defaults' }));
    const content = within(screen.getByRole('region', { name: 'Content' }));
    await userEvent.click(await content.findByRole('button', { name: 'Override Live calls' }));
    await userEvent.click(
      await content.findByRole('combobox', { name: 'Voice: Provider default' }),
    );
    await userEvent.click(await screen.findByRole('option', { name: 'Liora' }));
    await waitForSelectClose();
    await userEvent.click(content.getByRole('combobox', { name: 'Spoken language: Automatic' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Brazilian Portuguese' }));
    await waitForSelectClose();
    const save = content.getByRole('button', { name: 'Save defaults' });
    await userEvent.click(save);
    await waitFor(() =>
      expect(content.getByRole('button', { name: 'Save defaults' })).toBeDisabled(),
    );
    await expect(content.getByRole('combobox', { name: 'Voice: Liora' })).toBeVisible();
    await userEvent.click(content.getByRole('button', { name: 'Override Voice replies' }));
    const reply = within(content.getByRole('region', { name: 'Voice reply account' }));
    await userEvent.click(reply.getByRole('combobox', { name: 'Spoken language: Automatic' }));
    await expect(
      await screen.findByRole('option', { name: 'Brazilian Portuguese' }),
    ).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    await waitForSelectClose();
  },
};

export const LiveCallsOffAndChoose: Story = {
  play: async ({ userEvent }) => {
    fireEvent.click(await screen.findByLabelText('Actions for Basil'));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Agent defaults' }));
    const content = within(screen.getByRole('region', { name: 'Content' }));
    await userEvent.click(await content.findByRole('button', { name: 'Override Live calls' }));
    const live = within(content.getByRole('region', { name: 'Live call account' }));
    await userEvent.click(live.getByRole('combobox', { name: 'Live call account: Voice API' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Off' }));
    await waitForSelectClose();
    const save = content.getByRole('button', { name: 'Save defaults' });
    await userEvent.click(save);
    await waitFor(() =>
      expect(content.getByRole('button', { name: 'Save defaults' })).toBeDisabled(),
    );
    const off = live.getByRole('combobox', { name: 'Live call account: Off' });
    await expect(live.queryByRole('combobox', { name: /^Voice:/ })).not.toBeInTheDocument();

    await userEvent.click(off);
    await userEvent.click(await screen.findByRole('option', { name: 'Choose when calling' }));
    await waitForSelectClose();
    await userEvent.click(save);
    await waitFor(() =>
      expect(content.getByRole('button', { name: 'Save defaults' })).toBeDisabled(),
    );
    await expect(
      live.getByRole('combobox', { name: 'Live call account: Choose when calling' }),
    ).toBeVisible();
  },
};

export const SearchAndManageMemories: Story = {
  globals: { theme: 'dark' },
  play: async ({ userEvent }) => {
    fireEvent.click(await screen.findByLabelText('Actions for Basil'));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Memories' }));
    const content = within(screen.getByRole('region', { name: 'Content' }));
    await waitFor(() => expect(content.getByRole('heading', { name: 'Memories' })).toBeVisible(), {
      timeout: 4000,
    });
    const search = content.getByRole('searchbox', { name: 'Search memories' });
    await userEvent.type(search, 'tea');
    await waitFor(() =>
      expect(content.queryByRole('button', { name: 'Open trail-plan' })).not.toBeInTheDocument(),
    );
    await userEvent.click(await content.findByRole('button', { name: 'Open club-preferences' }));
    const inspector = within(await screen.findByRole('complementary', { name: 'Inspector' }));
    await expect(await inspector.findByText('Green tea')).toBeVisible();
    await userEvent.click(inspector.getByRole('button', { name: 'Edit memory' }));
    const markdown = inspector.getByRole('textbox', { name: 'Content' });
    await userEvent.clear(markdown);
    await userEvent.type(markdown, '**Jasmine tea** after meetings.');
    await userEvent.click(inspector.getByRole('button', { name: 'Save memory' }));
    await expect(await inspector.findByText('Jasmine tea')).toBeVisible();
    await userEvent.click(inspector.getByRole('button', { name: 'Close memory inspector' }));
    await userEvent.clear(search);

    await userEvent.click(content.getByRole('button', { name: 'New memory' }));
    const duplicate = within(await screen.findByRole('complementary', { name: 'Inspector' }));
    await userEvent.type(
      await duplicate.findByRole('textbox', { name: 'Memory key' }),
      'club-preferences',
    );
    await userEvent.type(
      duplicate.getByRole('textbox', { name: 'Content' }),
      'Different preference',
    );
    await userEvent.click(duplicate.getByRole('button', { name: 'Create memory' }));
    await expect(await duplicate.findByRole('alert')).toBeVisible();
    await userEvent.click(duplicate.getByRole('button', { name: 'Close memory inspector' }));
    await userEvent.click(await content.findByRole('button', { name: 'Open club-preferences' }));
    await expect(await inspector.findByText('Jasmine tea')).toBeVisible();
    await userEvent.click(inspector.getByRole('button', { name: 'Close memory inspector' }));

    await userEvent.click(content.getByRole('button', { name: /^Flash$/ }));
    await expect(await content.findByRole('button', { name: 'Open trail-plan' })).toBeVisible();
    await userEvent.click(content.getByRole('button', { name: 'New memory' }));
    const draft = within(await screen.findByRole('complementary', { name: 'Inspector' }));
    await userEvent.type(await draft.findByRole('textbox', { name: 'Memory key' }), 'gear-check');
    await userEvent.click(draft.getByRole('button', { name: /^Flash$/ }));
    await userEvent.type(draft.getByRole('textbox', { name: 'Content' }), '# Pack a map');
    await userEvent.click(draft.getByRole('button', { name: 'Create memory' }));
    await expect(await draft.findByRole('heading', { name: 'Pack a map' })).toBeVisible();
    await userEvent.click(draft.getByRole('button', { name: 'Memory actions' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete memory' }));
    const confirmation = within(await screen.findByRole('dialog', { name: 'Delete memory?' }));
    const confirm = confirmation.getByRole('button', { name: 'Delete memory' });
    await expect(confirm).toBeDisabled();
    await userEvent.type(
      confirmation.getByRole('textbox', { name: 'Type the name to confirm' }),
      'gear-check',
    );
    await userEvent.click(confirm);
    await waitFor(() =>
      expect(content.queryByRole('button', { name: 'Open gear-check' })).not.toBeInTheDocument(),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Back' }));
    await waitFor(() => {
      const chat = content.getByRole('heading', { name: 'Chat' });
      expect(chat).toBeVisible();
    });
  },
};
