import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fireEvent, fn, screen, waitFor, within } from 'storybook/test';
import type { WorkspaceGateway } from '../../hooks/workspace/useWorkspaceAgents';
import { useTurnActivityStore } from '../../stores/turnActivityStore';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { AgentList } from './AgentList';

const retry = fn();

const gateways: WorkspaceGateway[] = [
  {
    connection: { id: 'local', kind: 'local', name: 'Local' },
    status: 'connected',
    pending: false,
    canCreate: true,
    agents: [
      {
        id: 'shared-id',
        gatewayId: 'local',
        gatewayName: 'Local',
        name: 'Jian',
        role: null,
        avatar: null,
      },
    ],
  },
  {
    connection: { id: 'cloud', kind: 'remote', name: 'Jian Cloud' },
    status: 'connected',
    pending: false,
    canCreate: true,
    agents: [
      {
        id: 'shared-id',
        gatewayId: 'cloud',
        gatewayName: 'Jian Cloud',
        name: 'Atlas',
        role: null,
        avatar: null,
      },
    ],
  },
  {
    connection: { id: 'studio', kind: 'remote', name: 'Studio' },
    status: 'offline',
    pending: false,
    canCreate: false,
    retry,
    agents: [
      {
        id: 'cached-id',
        gatewayId: 'studio',
        gatewayName: 'Studio',
        name: 'Sage',
        role: null,
        avatar: null,
      },
    ],
  },
  {
    connection: { id: 'lab', kind: 'remote', name: 'Lab' },
    status: 'connected',
    pending: false,
    canCreate: true,
    agents: [],
  },
];

const meta = {
  title: 'Components/Agent List',
  component: AgentList,
  beforeEach: () => {
    const { preferences } = useWorkspaceStore.getState();
    useWorkspaceStore.setState({ preferences: {} });
    return () => useWorkspaceStore.setState({ preferences });
  },
  args: {
    gateways,
    selected: gateways[1]?.agents[0],
    conversationId: null,
    onOpenThread: fn(),
    onSelect: fn(),
    onNewChat: fn(),
    onCreate: fn(),
  },
  decorators: [
    (Story) => (
      <div className="flex w-64 flex-col bg-surface py-2">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof AgentList>;

export default meta;

type Story = StoryObj<typeof meta>;

export const ConcurrentAgentActivity: Story = {
  beforeEach: () => {
    const fetch = window.fetch;
    const { active } = useTurnActivityStore.getState();
    window.fetch = (input, options) => {
      const request = input instanceof Request ? input : new Request(input, options);
      if (
        new URL(request.url).pathname !== '/gateways/cloud/v1/llm/agents/shared-id/conversations'
      ) {
        return fetch(input, options);
      }
      return Promise.resolve(
        Response.json([
          {
            id: 'server-thread',
            title: 'Planning',
            status: 'running',
            createdAt: new Date().toISOString(),
          },
        ]),
      );
    };
    return () => {
      useTurnActivityStore.setState({ active });
      window.fetch = fetch;
    };
  },
  play: async ({ canvas }) => {
    const cloud = within(canvas.getByRole('region', { name: 'Jian Cloud' }));
    const local = within(canvas.getByRole('region', { name: 'This device' }));
    const card = cloud.getByRole('button', { name: /^Atlas/ });
    await expect(await cloud.findByText('Working…')).toBeVisible();
    const height = card.getBoundingClientRect().height;
    const { begin, attachConversation, end } = useTurnActivityStore.getState();
    begin('cloud', 'shared-id', 'server-thread', () => {});
    const other = begin('cloud', 'shared-id', null, () => {});
    if (!other) throw new Error('Could not start a second conversation');
    begin('local', 'shared-id', 'server-thread', () => {});

    await expect(await cloud.findByText('2 threads running')).toBeVisible();
    await expect(await local.findByText('Working…')).toBeVisible();
    await expect(card.getBoundingClientRect().height).toBe(height);

    attachConversation(other, 'new-thread');
    await expect(cloud.getByText('2 threads running')).toBeVisible();
    end(other);
    await expect(await cloud.findByText('Working…')).toBeVisible();
  },
};

export const MultipleGateways: Story = {
  play: async ({ args, canvas, userEvent }) => {
    const local = within(canvas.getByRole('region', { name: 'This device' }));
    const cloud = within(canvas.getByRole('region', { name: 'Jian Cloud' }));
    const studio = within(canvas.getByRole('region', { name: 'Studio' }));
    const lab = within(canvas.getByRole('region', { name: 'Lab' }));
    await expect(local.getByRole('button', { name: 'Jian' })).not.toHaveAttribute('aria-current');
    await expect(cloud.getByRole('button', { name: 'Atlas' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(studio.getByRole('button', { name: 'Sage' })).toBeVisible();
    await expect(lab.getByText('No agents yet.')).toBeVisible();
    await expect(studio.getByRole('button', { name: 'New agent on Studio' })).toBeDisabled();
    await userEvent.click(studio.getByRole('button', { name: 'Retry' }));
    await expect(retry).toHaveBeenCalledTimes(1);

    const toggle = cloud.getByRole('button', { name: 'Jian Cloud Connected' });
    await userEvent.click(toggle);
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await waitFor(() =>
      expect(cloud.queryByRole('button', { name: 'Atlas' })).not.toBeInTheDocument(),
    );
    await expect(local.getByRole('button', { name: 'Jian' })).toBeVisible();

    await userEvent.click(cloud.getByRole('button', { name: 'New agent on Jian Cloud' }));
    await expect(args.onCreate).toHaveBeenCalledWith(gateways[1]?.connection);
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(toggle);
    await waitFor(() => {
      const panel = document.getElementById(toggle.getAttribute('aria-controls') ?? '');
      return expect(panel?.firstElementChild).toHaveStyle({ opacity: '1' });
    });
    await userEvent.click(cloud.getByRole('button', { name: 'Atlas' }));
    await expect(args.onSelect).toHaveBeenCalledWith(gateways[1]?.agents[0]);
  },
};

export const AgentDialogExit: Story = {
  play: async ({ canvas, userEvent }) => {
    const agent = canvas.getByRole('button', { name: 'Atlas' });
    const actions = canvas.getByLabelText('Actions for Atlas');
    const newChat = canvas.getByLabelText('New chat with Atlas');
    agent.focus();
    await expect(actions).not.toBeVisible();
    await expect(newChat).not.toBeVisible();
    fireEvent.click(actions);
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Edit...' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit agent' });
    await waitFor(() => expect(dialog).toHaveStyle({ opacity: '1' }));

    await userEvent.keyboard('{Escape}');
    await expect(dialog).toHaveAttribute('data-ending-style');
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
  },
};

export const EditRole: Story = {
  beforeEach: () => {
    const fetch = window.fetch;
    const original = { ...gateways[1]?.agents[0], role: 'developer', instructions: '' };
    window.fetch = async (input, options) => {
      const request = input instanceof Request ? input : new Request(input, options);
      if (new URL(request.url).pathname !== '/gateways/cloud/v1/agents/shared-id') {
        return fetch(input, options);
      }
      if (request.method !== 'PATCH') return Response.json(original);
      const changes = await request.json();
      expect(changes.role).toBe('research-partner');
      return Response.json({ ...original, ...changes });
    };
    return () => {
      window.fetch = fetch;
    };
  },
  play: async ({ canvas, userEvent }) => {
    fireEvent.click(canvas.getByLabelText('Actions for Atlas'));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Edit...' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit agent' });
    await userEvent.click(await within(dialog).findByRole('combobox', { name: 'Role: Developer' }));
    await userEvent.type(await screen.findByRole('combobox', { name: 'Search roles' }), 'research');
    await userEvent.click(await screen.findByRole('option', { name: 'Research partner' }));
    await expect(
      within(dialog).getByRole('combobox', { name: 'Role: Research partner' }),
    ).toBeVisible();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
  },
};

export const AgentThreads: Story = {
  globals: { theme: 'light' },
  args: { conversationId: 'same-thread', onSelect: fn() },
  beforeEach: () => {
    const fetch = window.fetch;
    window.fetch = (input, options) => {
      const request = input instanceof Request ? input : new Request(input, options);
      const match = /^\/gateways\/(local|cloud)\/v1\/llm\/agents\/shared-id\/conversations$/.exec(
        new URL(request.url).pathname,
      );
      if (!match) return fetch(input, options);
      return Promise.resolve(
        Response.json([
          {
            id: 'same-thread',
            title: match[1] === 'local' ? 'Local planning' : 'Cloud planning',
            createdAt: new Date(Date.now() - 3_600_000).toISOString(),
          },
          {
            id: 'other-thread',
            title: match[1] === 'local' ? 'Local handoff' : 'Cloud handoff',
            createdAt: new Date(Date.now() - 86_400_000).toISOString(),
          },
        ]),
      );
    };
    return () => {
      window.fetch = fetch;
    };
  },
  play: async ({ args, canvas, userEvent }) => {
    const local = within(canvas.getByRole('region', { name: 'This device' }));
    const cloud = within(canvas.getByRole('region', { name: 'Jian Cloud' }));
    const localThreads = local.getByRole('button', { name: 'Threads for Jian' });
    const cloudThreads = cloud.getByRole('button', { name: 'Threads for Atlas' });
    const cloudGateway = cloud.getByRole('button', { name: 'Jian Cloud Connected' });

    await expect(localThreads).toHaveAttribute('aria-expanded', 'false');
    await expect(cloudThreads).toHaveAttribute('aria-expanded', 'false');
    await userEvent.dblClick(cloud.getByRole('button', { name: 'Atlas' }));
    await expect(cloudThreads).toHaveAttribute('aria-expanded', 'true');
    await expect(args.onSelect).not.toHaveBeenCalled();
    const cloudThread = await cloud.findByRole('button', {
      name: /^(?!Actions for |Pin |Unpin ).*Cloud planning/,
    });
    await expect(cloudThread).toHaveAttribute('aria-current', 'page');
    await waitFor(() => expect(within(cloudThread).getByText('1h')).toBeVisible());
    const agentButton = cloud.getByRole('button', { name: 'Atlas' });
    const card = document.getElementById(
      cloudThreads.getAttribute('aria-controls') ?? '',
    )?.parentElement;
    await expect(card).toContainElement(agentButton);
    const handoff = cloud.getByRole('button', {
      name: /^(?!Actions for |Pin |Unpin ).*Cloud handoff/,
    });
    const handoffRow = handoff.parentElement?.parentElement;
    if (!handoffRow) throw new Error('Expected a conversation row.');
    await expect(getComputedStyle(handoffRow).backgroundColor).toBe('rgba(0, 0, 0, 0)');
    await waitFor(() => {
      const agentRow = agentButton.getBoundingClientRect();
      const chatRow = cloudThread.getBoundingClientRect();
      expect(chatRow.left).toBeGreaterThan(agentRow.left);
      expect(chatRow.right).toBeLessThan(agentRow.right);
      expect(chatRow.height).toBeLessThan(agentRow.height);
      expect(handoff.getBoundingClientRect().top - chatRow.bottom).toBe(1);
    });
    await expect(localThreads).toHaveAttribute('aria-expanded', 'false');
    const activeRow = cloudThread.closest('[data-selected]');
    if (!activeRow) throw new Error('Expected the selected conversation row.');
    await expect(activeRow).toHaveStyle({ backgroundColor: '#fff' });
    await userEvent.hover(cloudThread);
    await waitFor(() => expect(activeRow).toHaveStyle({ backgroundColor: '#fff' }));
    await userEvent.click(cloudThread);
    await expect(args.onOpenThread).toHaveBeenCalledWith('cloud', 'shared-id', 'same-thread');

    fireEvent.click(localThreads);
    const localThread = await local.findByRole('button', {
      name: /^(?!Actions for |Pin |Unpin ).*Local planning/,
    });
    await expect(localThread).not.toHaveAttribute('aria-current');
    await userEvent.click(localThread);
    await expect(args.onOpenThread).toHaveBeenCalledWith('local', 'shared-id', 'same-thread');

    await userEvent.click(cloudGateway);
    await waitFor(() =>
      expect(
        cloud.queryByRole('button', { name: /^(?!Actions for |Pin |Unpin ).*Cloud planning/ }),
      ).not.toBeInTheDocument(),
    );
    await expect(localThread).toBeVisible();
    await userEvent.click(cloudGateway);
    await waitFor(() =>
      expect(
        cloud.getByRole('button', { name: /^(?!Actions for |Pin |Unpin ).*Cloud planning/ }),
      ).toBeVisible(),
    );

    if (!card) throw new Error('Expected a shared agent card.');
    const background = getComputedStyle(card).backgroundColor;
    await userEvent.dblClick(cloud.getByRole('button', { name: 'Atlas' }));
    await expect(getComputedStyle(card).backgroundColor).toBe(background);
    await waitFor(() =>
      expect(
        cloud.queryByRole('button', { name: /^(?!Actions for |Pin |Unpin ).*Cloud planning/ }),
      ).not.toBeInTheDocument(),
    );
    await expect(getComputedStyle(card).backgroundColor).toBe(background);
    await expect(localThread).toBeVisible();
    fireEvent.click(cloud.getByLabelText('New chat with Atlas'));
    await expect(args.onNewChat).toHaveBeenCalledOnce();
    await expect(args.onNewChat).toHaveBeenCalledWith(gateways[1]?.agents[0]);
    await expect(cloud.getByRole('button', { name: 'Threads for Atlas' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    const threadsPanel = document.getElementById(cloudThreads.getAttribute('aria-controls') ?? '');
    await waitFor(() => expect(threadsPanel?.firstElementChild ?? null).toBeNull());
  },
};

let finishThreadLoad: (() => void) | undefined;

export const ConversationControls: Story = {
  args: AgentThreads.args,
  beforeEach: AgentThreads.beforeEach,
};

export const SlowThreadExpansion: Story = {
  beforeEach: () => {
    const fetch = window.fetch;
    window.fetch = (input, options) => {
      const request = input instanceof Request ? input : new Request(input, options);
      if (
        new URL(request.url).pathname !== '/gateways/local/v1/llm/agents/shared-id/conversations'
      ) {
        return fetch(input, options);
      }
      return new Promise((resolve) => {
        finishThreadLoad = () =>
          resolve(
            Response.json([
              { id: 'slow-thread', title: 'Project notes', createdAt: new Date().toISOString() },
            ]),
          );
      });
    };
    return () => {
      finishThreadLoad?.();
      finishThreadLoad = undefined;
      window.fetch = fetch;
    };
  },
  play: async ({ canvas }) => {
    const nav = canvas.getByRole('navigation', { name: 'Agents' });
    const groups = canvas.getByRole('region', { name: 'Groups' });
    const toggle = canvas.getByRole('button', { name: 'Threads for Jian' });
    const groupPosition = () =>
      groups.getBoundingClientRect().top - nav.getBoundingClientRect().top + nav.scrollTop;
    fireEvent.click(toggle);
    const disclosure = document.getElementById(toggle.getAttribute('aria-controls') ?? '');
    await waitFor(() => expect(disclosure?.firstElementChild).toHaveStyle({ opacity: '1' }));
    await waitFor(() => expect(finishThreadLoad).toBeDefined());
    const loadingPosition = groupPosition();
    finishThreadLoad?.();
    await expect(
      await canvas.findByRole('button', { name: /^(?!Actions for |Pin |Unpin ).*Project notes/ }),
    ).toBeVisible();
    await expect(loadingPosition).toBeLessThanOrEqual(groupPosition() + 0.5);
  },
};

export const ManageConversations: Story = {
  beforeEach: () => {
    const fetch = window.fetch;
    const path = '/gateways/local/v1/llm/agents/shared-id/conversations';
    let deleteFailed = false;
    let threads = [
      { id: 'notes', title: 'Project notes', status: 'done' },
      { id: 'running', title: 'Weekly report', status: 'running' },
      { id: 'waiting', title: 'Design review', status: 'pending' },
      { id: 'idle', title: 'Draft', status: 'idle' },
    ].map((thread) => ({
      ...thread,
      archived: false,
      createdAt: new Date().toISOString(),
    }));
    window.fetch = async (input, options) => {
      const request = input instanceof Request ? input : new Request(input, options);
      const { pathname } = new URL(request.url);
      if (pathname === path) return Response.json(threads);
      const id = pathname.startsWith(`${path}/`) ? pathname.slice(path.length + 1) : '';
      if (!id) return fetch(input, options);
      if (request.method === 'POST' && id === 'notes/title') {
        return Response.json({ title: 'Sprint planning' });
      }
      if (request.method === 'PATCH') {
        const changes = await request.json();
        if ('pinned' in changes) return Response.json({ error: 'Not found' }, { status: 404 });
        threads = threads.map((thread) => (thread.id === id ? { ...thread, ...changes } : thread));
      } else if (request.method === 'DELETE') {
        if (!deleteFailed) {
          deleteFailed = true;
          return Response.json({ error: 'Could not delete conversation' }, { status: 500 });
        }
        threads = threads.filter((thread) => thread.id !== id);
      }
      return new Response(null, { status: 204 });
    };
    return () => {
      window.fetch = fetch;
    };
  },
  play: async ({ canvas, userEvent }) => {
    const local = within(canvas.getByRole('region', { name: 'This device' }));
    const disclosure = local.getByRole('button', { name: 'Threads for Jian' });
    await expect(disclosure).not.toBeVisible();
    fireEvent.click(disclosure);
    const notes = await local.findByRole('button', {
      name: /^(?!Actions for |Pin |Unpin ).*Project notes/,
    });
    await expect(within(notes).getByRole('img', { name: 'Done' })).toBeInTheDocument();
    await expect(local.getByRole('img', { name: 'Running' })).toBeInTheDocument();
    await expect(local.getByRole('img', { name: 'Waiting for input' })).toBeInTheDocument();
    await expect(local.getByRole('img', { name: 'Idle' })).toBeInTheDocument();
    const draft = local.getByRole('button', { name: /^Idle Draft/ });
    const timestamp = within(draft).getByText('Now');
    await waitFor(() => expect(timestamp).toBeVisible());
    const pin = local.getByRole('button', { name: 'Pin Draft' });
    await expect(pin.getBoundingClientRect().height).toBeLessThan(
      draft.getBoundingClientRect().height,
    );
    const from = draft.getBoundingClientRect().top;
    const to = notes.getBoundingClientRect().top;
    fireEvent.click(pin);
    await waitFor(
      () => {
        const position = draft.getBoundingClientRect().top;
        expect(position).toBeGreaterThan(to + 1);
        expect(position).toBeLessThan(from - 1);
      },
      { interval: 16 },
    );
    await waitFor(() => expect(draft.getBoundingClientRect().top).toBeCloseTo(to, 0));
    await waitFor(() => expect(draft).toHaveAccessibleDescription('Pinned'));
    await expect(
      draft.compareDocumentPosition(notes) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await expect(
      JSON.parse(localStorage.getItem('jian-conversation-pins') ?? '{}').state.byAgent,
    ).toEqual({ '["local","shared-id"]': ['idle'] });
    fireEvent.click(local.getByRole('button', { name: 'Unpin Draft' }));
    await waitFor(() => expect(draft).not.toHaveAccessibleDescription('Pinned'));
    await userEvent.pointer({ keys: '[MouseRight]', target: notes });
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Rename…' }));
    const rename = within(await screen.findByRole('dialog', { name: 'Rename conversation' }));
    await userEvent.click(rename.getByRole('button', { name: 'Generate with AI' }));
    await waitFor(() => expect(rename.getByLabelText('Title')).toHaveValue('Sprint planning'));
    await expect(notes).toHaveTextContent('Project notes');
    await userEvent.clear(rename.getByLabelText('Title'));
    await userEvent.type(rename.getByLabelText('Title'), 'Sprint notes');
    await userEvent.click(rename.getByRole('button', { name: 'Save name' }));
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Rename conversation' })).not.toBeInTheDocument(),
    );

    const actions = () => local.getByRole('button', { name: 'Actions for Sprint notes' });
    await userEvent.hover(
      local.getByRole('button', { name: /^(?!Actions for |Pin |Unpin ).*Sprint notes/ }),
    );
    fireEvent.click(actions());
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Archive' }));
    const archive = await local.findByRole('button', { name: 'Archived chats' });
    await expect(
      local.queryByRole('button', { name: /^(?!Actions for |Pin |Unpin ).*Sprint notes/ }),
    ).not.toBeInTheDocument();
    await userEvent.click(archive);
    const archived = await local.findByRole('button', {
      name: /^(?!Actions for |Pin |Unpin ).*Sprint notes/,
    });
    await userEvent.hover(archived);
    fireEvent.click(actions());
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Restore' }));
    await waitFor(() =>
      expect(local.queryByRole('button', { name: 'Archived chats' })).not.toBeInTheDocument(),
    );

    await userEvent.hover(
      local.getByRole('button', { name: /^(?!Actions for |Pin |Unpin ).*Sprint notes/ }),
    );
    const askToDelete = async () => {
      fireEvent.click(actions());
      await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete…' }));
      return within(await screen.findByRole('dialog', { name: 'Delete conversation?' }));
    };
    const confirmation = await askToDelete();
    await expect(confirmation.queryByRole('textbox')).not.toBeInTheDocument();
    await userEvent.click(confirmation.getByRole('button', { name: 'Cancel' }));
    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: 'Delete conversation?' }),
      ).not.toBeInTheDocument(),
    );
    await expect(actions()).toBeInTheDocument();

    const deletion = await askToDelete();
    const confirm = deletion.getByRole('button', { name: 'Delete conversation' });
    await userEvent.click(confirm);
    await expect(await deletion.findByRole('alert')).toHaveTextContent(
      'Could not delete conversation',
    );
    await userEvent.click(confirm);
    await waitFor(() =>
      expect(
        local.queryByRole('button', { name: /^(?!Actions for |Pin |Unpin ).*Sprint notes/ }),
      ).not.toBeInTheDocument(),
    );
  },
};

export const OverrideVoice: Story = {
  beforeEach: () => {
    const fetch = window.fetch;
    const speech = { provider: 'xai', accountId: 'voice-api', voiceId: 'eve' };
    const inherited = {
      conversationModel: null,
      webSearchProvider: null,
      imageGenerationModel: null,
      audioAccountId: null,
      speech,
    };
    window.fetch = async (input, options) => {
      const request = input instanceof Request ? input : new Request(input, options);
      const { pathname } = new URL(request.url);
      if (pathname === '/gateways/cloud/v1/agents/shared-id/defaults') {
        if (request.method === 'PATCH') {
          const patch = await request.json();
          expect(patch).toEqual({
            inherit: [],
            values: { speech: { ...speech, voiceId: 'rex' } },
          });
          return Response.json({
            inherited,
            overrides: patch.values,
            effective: { ...inherited, ...patch.values },
          });
        }
        return Response.json({ inherited, overrides: {}, effective: inherited });
      }
      if (pathname === '/gateways/cloud/v1/providers') {
        return Response.json([
          { id: 'voice-api', provider: 'xai', label: 'Voice API', active: true, mode: 'api' },
        ]);
      }
      if (pathname === '/gateways/cloud/v1/media/voices') {
        return Response.json([
          { id: 'eve', label: 'Eve' },
          { id: 'rex', label: 'Rex' },
        ]);
      }
      if (pathname === '/gateways/cloud/v1/web-search') return Response.json({ providers: [] });
      if (pathname.startsWith('/gateways/cloud/v1/')) return Response.json([]);
      return fetch(input, options);
    };
    return () => {
      window.fetch = fetch;
    };
  },
  play: async ({ canvas, userEvent }) => {
    fireEvent.click(canvas.getByLabelText('Actions for Atlas'));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Agent defaults…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Agent defaults' });
    const fields = within(dialog);
    await userEvent.click(await fields.findByRole('button', { name: 'Override Voice replies' }));
    await userEvent.click(
      fields.getByRole('button', { name: 'Use gateway default for Voice replies' }),
    );
    await expect(fields.queryByRole('combobox', { name: /^Voice:/ })).not.toBeInTheDocument();
    await userEvent.click(fields.getByRole('button', { name: 'Override Voice replies' }));
    await userEvent.click(await fields.findByRole('combobox', { name: 'Voice: Eve' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Rex' }));
    await userEvent.click(fields.getByRole('button', { name: 'Save defaults' }));
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
  },
};
