import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, screen, waitFor, within } from 'storybook/test';
import type { WorkspaceGateway } from '../../hooks/workspace/useWorkspaceAgents';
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
    const actions = canvas.getByRole('button', { name: 'Actions for Atlas' });
    await userEvent.click(actions);
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Edit...' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit agent' });
    await waitFor(() => expect(dialog).toHaveStyle({ opacity: '1' }));

    await userEvent.keyboard('{Escape}');
    await expect(dialog).toHaveAttribute('data-ending-style');
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    await waitFor(() => expect(actions).toHaveFocus());
    await expect(actions).toHaveStyle({ outlineStyle: 'none' });

    await userEvent.tab();
    await expect(canvas.getByRole('button', { name: 'New chat with Atlas' })).toHaveFocus();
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
    await userEvent.click(canvas.getByRole('button', { name: 'Actions for Atlas' }));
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
    const cloudThread = await cloud.findByRole('button', { name: /Cloud planning/ });
    await expect(cloudThread).toHaveAttribute('aria-current', 'page');
    await expect(localThreads).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(cloudThread);
    await expect(args.onOpenThread).toHaveBeenCalledWith('cloud', 'shared-id', 'same-thread');

    await userEvent.click(localThreads);
    const localThread = await local.findByRole('button', { name: /Local planning/ });
    await expect(localThread).not.toHaveAttribute('aria-current');
    await userEvent.click(localThread);
    await expect(args.onOpenThread).toHaveBeenCalledWith('local', 'shared-id', 'same-thread');

    await userEvent.click(cloudGateway);
    await waitFor(() =>
      expect(cloud.queryByRole('button', { name: /Cloud planning/ })).not.toBeInTheDocument(),
    );
    await expect(localThread).toBeVisible();
    await userEvent.click(cloudGateway);
    await waitFor(() =>
      expect(cloud.getByRole('button', { name: /Cloud planning/ })).toBeVisible(),
    );

    await userEvent.dblClick(cloud.getByRole('button', { name: 'Atlas' }));
    await waitFor(() =>
      expect(cloud.queryByRole('button', { name: /Cloud planning/ })).not.toBeInTheDocument(),
    );
    await expect(localThread).toBeVisible();
    await userEvent.click(cloud.getByRole('button', { name: 'New chat with Atlas' }));
    await expect(args.onNewChat).toHaveBeenCalledOnce();
    await expect(args.onNewChat).toHaveBeenCalledWith(gateways[1]?.agents[0]);
    await expect(cloud.getByRole('button', { name: 'Threads for Atlas' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
  },
};
