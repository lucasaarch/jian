import type { DeviceSummary, MachineSummary } from '@jian/protocol';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, mocked, screen, userEvent, waitFor, within } from 'storybook/test';
import { useLiveThreads } from '../../hooks/useThreads';
import * as api from '../../platform/machinesApi';
import { machine, phone, unseen } from '../../storybook/machines';
import { mockThreads } from '../../storybook/threads';
import { MachinesPage } from './MachinesPage';

/** The page as the app has it, where what happens on the gateway is heard. */
function Live({ gatewayUrl, thisMachineId }: { gatewayUrl: string; thisMachineId?: string }) {
  useLiveThreads(gatewayUrl);
  return <MachinesPage gatewayUrl={gatewayUrl} thisMachineId={thisMachineId} />;
}

let gateways = 0;
let threads: ReturnType<typeof mockThreads>;
/** What the gateway has, as a story changes it. */
let held: MachineSummary[] = [];
let heldPhones: DeviceSummary[] = [];

const has = (...machines: MachineSummary[]) => {
  held = machines;
};
const becomes = (now: MachineSummary) => {
  held = [...held.filter(({ id }) => id !== now.id), now];
  threads.hear({ type: 'machine', ...now });
};

const choose = async (name: string, action: string) => {
  await userEvent.click(await screen.findByRole('button', { name: `More about ${name}` }));
  // Seen before it can be pressed: while it opens it takes no pointer.
  const item = await screen.findByRole('menuitem', { name: action });
  await waitFor(() => {
    expect(item).toBeVisible();
    for (let part: Element | null = item; part; part = part.parentElement)
      expect(getComputedStyle(part).pointerEvents).not.toBe('none');
  });
  await userEvent.click(item);
  // A dialog that opens hides it from the roles while it is still leaving.
  await waitFor(() => expect(screen.queryByRole('menu', { hidden: true })).toBeNull());
};

const meta = {
  title: 'Components/Settings/Machines Page',
  component: Live,
  args: { gatewayUrl: '' },
  parameters: { layout: 'fullscreen' },
  decorators: [
    (Story) => (
      <div className="flex h-dvh flex-col bg-canvas text-ink">
        <Story />
      </div>
    ),
  ],
  beforeEach: ({ args }) => {
    gateways += 1;
    args.gatewayUrl = `https://machines-${gateways}.test`;
    threads = mockThreads();
    has();
    heldPhones = [];
    mocked(api.listDevices).mockReset();
    mocked(api.listDevices).mockImplementation(async () => heldPhones);
    mocked(api.revokeDevice).mockReset();
    mocked(api.revokeDevice).mockImplementation(async (_url, id) => {
      heldPhones = heldPhones.map((one) => (one.id === id ? { ...one, revoked: true } : one));
    });
    mocked(api.listMachines).mockReset();
    mocked(api.listMachines).mockImplementation(async () => held);
    mocked(api.issueMachine).mockReset();
    mocked(api.issueMachine).mockImplementation(async (_url, name) => {
      const made = unseen({ id: 'machine-new', name });
      becomes(made);
      return { machine: made, token: 'token-synthetic-new' };
    });
    mocked(api.rotateMachine).mockReset();
    mocked(api.rotateMachine).mockImplementation(async (_url, id) => ({
      machine: held.find((one) => one.id === id) ?? machine({ id }),
      token: 'token-synthetic-again',
    }));
    mocked(api.revokeMachine).mockReset();
    mocked(api.revokeMachine).mockImplementation(async (_url, id) => {
      becomes(machine({ id, status: 'revoked' }));
    });
  },
} satisfies Meta<typeof Live>;

export default meta;
type Story = StoryObj<typeof meta>;

export const MachinesEmpty: Story = {
  play: async () => {
    await expect(await screen.findByRole('button', { name: 'Connect a machine' })).toBeVisible();
    await expect(screen.queryByText('This computer')).toBeNull();
    await expect(screen.queryByRole('heading', { name: 'Phones' })).toBeNull();
  },
};

/** The machine this app is says so, and the others do not. */
export const MachinesWithThisComputer: Story = {
  args: { thisMachineId: 'machine-1' },
  beforeEach: () => has(machine(), machine({ id: 'machine-2', name: 'Build box' })),
  play: async () => {
    await expect(await screen.findByText('Build box')).toBeVisible();
    await expect(screen.getAllByText('This computer')).toHaveLength(1);
  },
};

/** A phone is removed only once asked twice; a removed one leaves the list. */
export const MachinesWithPhones: Story = {
  beforeEach: () => {
    heldPhones = [phone(), phone({ id: 'device-2', name: 'Old one', revoked: true })];
  },
  play: async ({ args }) => {
    await expect(await screen.findByText('Pocket')).toBeVisible();
    await expect(screen.queryByText('Old one')).toBeNull();
    await choose('Pocket', 'Remove');
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await expect(api.revokeDevice).not.toHaveBeenCalled();
    await choose('Pocket', 'Remove');
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Remove' }),
    );
    await expect(api.revokeDevice).toHaveBeenCalledWith(args.gatewayUrl, 'device-1');
    await waitFor(() => expect(screen.queryByText('Pocket')).toBeNull());
  },
};

/** On, off, never seen and cut off, each says which. */
export const EachState: Story = {
  beforeEach: () =>
    has(
      machine(),
      machine({
        id: 'machine-2',
        name: 'Build box',
        os: 'linux',
        system: 'Ubuntu 24.04.1 LTS',
        hostname: 'build',
        status: 'offline',
      }),
      unseen({ id: 'machine-3', name: 'Laptop' }),
      machine({
        id: 'machine-4',
        name: 'Office',
        os: 'windows',
        system: 'Windows 11',
        hostname: 'OFFICE-PC',
        status: 'revoked',
      }),
    ),
  play: async () => {
    await expect(await screen.findByText('macOS 15.4, studio.local')).toBeVisible();
    await expect(screen.getAllByText('Online')).toHaveLength(1);
    await expect(screen.getByText(/^Last seen/)).toBeVisible();
    await expect(screen.getByText('Never connected')).toBeVisible();
    await expect(screen.getByText(/needs a new token/)).toBeVisible();
    // What was cut off cannot be cut off again.
    await userEvent.click(screen.getByRole('button', { name: 'More about Office' }));
    await expect(await screen.findByRole('menuitem', { name: 'New token' })).toBeInTheDocument();
    await expect(screen.queryByRole('menuitem', { name: 'Disconnect' })).toBeNull();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
  },
};

/** Named, given its token, and seen to come, with nobody looking again. */
export const Connects: Story = {
  play: async ({ args }) => {
    await userEvent.click(await screen.findByRole('button', { name: 'Connect a machine' }));
    await userEvent.type(await screen.findByRole('textbox', { name: 'Name' }), 'Studio{Enter}');
    await expect(api.issueMachine).toHaveBeenCalledWith(args.gatewayUrl, 'Studio');
    await waitFor(() => expect(screen.getByText('token-synthetic-new')).toBeVisible());
    await expect(screen.getByRole('status')).toHaveTextContent('Waiting for it to connect.');
    becomes(machine({ id: 'machine-new' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Connected.'));
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await expect(screen.getByText('Online')).toBeVisible();
    await expect(screen.queryByText('token-synthetic-new')).toBeNull();
  },
};

export const CouldNotBeMade: Story = {
  beforeEach: () => {
    mocked(api.issueMachine).mockRejectedValue(new Error('The gateway did not answer. Try again.'));
  },
  play: async () => {
    await userEvent.click(await screen.findByRole('button', { name: 'Connect a machine' }));
    await userEvent.type(await screen.findByRole('textbox', { name: 'Name' }), 'Studio{Enter}');
    await expect(
      await screen.findByText('The gateway did not answer. Try again.'),
    ).toBeInTheDocument();
    // What was written is still there, to be sent again.
    await expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('Studio');
  },
};

/** One told as online for a moment after it was cut off has not connected with the new token. */
export const NewToken: Story = {
  beforeEach: () => has(machine()),
  play: async ({ args }) => {
    await choose('Studio', 'New token');
    const ask = await screen.findByRole('dialog');
    await expect(api.rotateMachine).not.toHaveBeenCalled();
    await userEvent.click(within(ask).getByRole('button', { name: 'Make a new token' }));
    await expect(api.rotateMachine).toHaveBeenCalledWith(args.gatewayUrl, 'machine-1');
    await waitFor(() => expect(screen.getByText('token-synthetic-again')).toBeVisible());
    const status = () => screen.getByRole('status');
    await expect(status()).toHaveTextContent('Waiting for it to connect.');
    becomes(machine({ status: 'offline' }));
    await expect(status()).toHaveTextContent('Waiting for it to connect.');
    becomes(machine({ lastSeenAt: '2026-01-02T11:00:00Z' }));
    await waitFor(() => expect(status()).toHaveTextContent('Connected.'));
  },
};

/** Nothing is cut off before it is asked. */
export const Disconnects: Story = {
  beforeEach: () => has(machine()),
  play: async ({ args }) => {
    await choose('Studio', 'Disconnect');
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await expect(api.revokeMachine).not.toHaveBeenCalled();
    await choose('Studio', 'Disconnect');
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Disconnect' }),
    );
    await expect(api.revokeMachine).toHaveBeenCalledWith(args.gatewayUrl, 'machine-1');
    await expect(await screen.findByText(/needs a new token/)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await expect(screen.queryByText('Online')).toBeNull();
  },
};

export const CouldNotBeRead: Story = {
  beforeEach: () => {
    mocked(api.listMachines).mockRejectedValue(new Error('The gateway did not answer. Try again.'));
  },
  play: async () => {
    await expect(await screen.findByRole('alert', {}, { timeout: 15_000 })).toHaveTextContent(
      'The gateway did not answer.',
    );
  },
};
