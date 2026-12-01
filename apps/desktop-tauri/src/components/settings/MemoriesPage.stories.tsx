import type { MemoryView } from '@jian/protocol';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, mocked, screen, userEvent, waitFor, within } from 'storybook/test';
import * as api from '../../platform/memoriesApi';
import { choose, closed, mira, PageRoom, refusal } from '../../storybook/settings';
import { mockThreads } from '../../storybook/threads';
import { MemoriesPage } from './MemoriesPage';

const memory = (key: string, content: string, kind = 'manual'): MemoryView => ({
  key,
  content,
  version: 1,
  expiresAt: null,
  origin: { thread: null, kind, participants: [] },
  links: [],
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-02T00:00:00Z',
});

let gateways = 0;
let held: MemoryView[] = [];

const meta = {
  title: 'Components/Settings/Memories Page',
  component: MemoriesPage,
  args: { gatewayUrl: '', agent: mira, onBack: fn() },
  parameters: { layout: 'fullscreen' },
  decorators: [
    (Story) => (
      <PageRoom>
        <Story />
      </PageRoom>
    ),
  ],
  beforeEach: ({ args }) => {
    gateways += 1;
    args.gatewayUrl = `http://memories-${gateways}.test`;
    mockThreads();
    held = [
      memory('coffee', 'Ana takes it black, and only before noon.', 'dm'),
      memory('office-hours', 'The office opens at nine.'),
    ];
    mocked(api.listMemories).mockReset();
    mocked(api.listMemories).mockImplementation(async (_url, _id, { query }) => ({
      items: held.filter(({ key, content }) => `${key} ${content}`.includes(query)),
      nextCursor: null,
    }));
    mocked(api.writeMemory).mockReset();
    mocked(api.writeMemory).mockImplementation(async (_url, _id, key, { content }) => {
      const old = held.find((one) => one.key === key);
      const now = { ...(old ?? memory(key, content)), content, version: (old?.version ?? 0) + 1 };
      held = [...held.filter((one) => one !== old), now];
      return now;
    });
    mocked(api.deleteMemory).mockReset();
    mocked(api.deleteMemory).mockImplementation(async (_url, _id, key) => {
      held = held.filter((one) => one.key !== key);
      return null;
    });
  },
} satisfies Meta<typeof MemoriesPage>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Some: Story = {
  play: async ({ args }) => {
    await expect(await screen.findByText(/^Learned in a private chat/)).toBeVisible();
    await expect(screen.getByText(/^Written by a person/)).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Mira' }));
    await expect(args.onBack).toHaveBeenCalledOnce();
  },
};

export const NoneYet: Story = {
  beforeEach: () => {
    held = [];
  },
  play: async () => {
    await expect(await screen.findByText(/^Nothing yet/)).toBeVisible();
  },
};

/** What is looked for is asked of the gateway, which knows all of them. */
export const Searches: Story = {
  play: async ({ args }) => {
    await screen.findByText('coffee');
    await userEvent.type(screen.getByRole('searchbox'), 'nine');
    await waitFor(() => expect(screen.queryByText('coffee')).toBeNull());
    await expect(screen.getByText('office-hours')).toBeVisible();
    await expect(api.listMemories).toHaveBeenLastCalledWith(args.gatewayUrl, mira.id, {
      query: 'nine',
      cursor: null,
    });
    await userEvent.type(screen.getByRole('searchbox'), 'zzz');
    await expect(await screen.findByText('None is found by that.')).toBeVisible();
  },
};

export const Writes: Story = {
  play: async ({ args }) => {
    await userEvent.click(await screen.findByRole('button', { name: 'New memory' }));
    await userEvent.type(await screen.findByRole('textbox', { name: 'Name' }), 'Parking');
    await userEvent.type(
      screen.getByRole('textbox', { name: 'What it remembers' }),
      'Level two, by the lift.',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await expect(api.writeMemory).toHaveBeenCalledWith(args.gatewayUrl, mira.id, 'parking', {
      content: 'Level two, by the lift.',
      expectedVersion: 0,
    });
    await closed();
    await expect(await screen.findByText('parking')).toBeVisible();
  },
};

/** Its origin is not the panel's to say: it is corrected, and stays of where it was learned. */
export const Corrects: Story = {
  play: async ({ args }) => {
    await userEvent.click(await screen.findByRole('button', { name: 'coffee' }));
    const field = await screen.findByRole('textbox', { name: 'What it remembers' });
    await userEvent.clear(field);
    await userEvent.type(field, 'Ana takes tea.');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await expect(api.writeMemory).toHaveBeenCalledWith(args.gatewayUrl, mira.id, 'coffee', {
      content: 'Ana takes tea.',
      expectedVersion: 1,
    });
    await closed();
    await expect(await screen.findByText('Ana takes tea.')).toBeVisible();
  },
};

/** Changed by the agent meanwhile, it is not written over, and what was typed is still there. */
export const ChangedMeanwhile: Story = {
  beforeEach: () => {
    mocked(api.writeMemory).mockRejectedValue(refusal(409, 'the stored version is 2'));
  },
  play: async () => {
    await userEvent.click(await screen.findByRole('button', { name: 'coffee' }));
    const field = await screen.findByRole('textbox', { name: 'What it remembers' });
    await userEvent.type(field, ' Or not.');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await expect(await screen.findByText(/changed meanwhile/)).toBeInTheDocument();
    await expect(field).toHaveValue('Ana takes it black, and only before noon. Or not.');
  },
};

export const NameTaken: Story = {
  beforeEach: () => {
    mocked(api.writeMemory).mockRejectedValue(refusal(409, 'the stored version is 1'));
  },
  play: async () => {
    await userEvent.click(await screen.findByRole('button', { name: 'New memory' }));
    await userEvent.type(await screen.findByRole('textbox', { name: 'Name' }), 'coffee');
    await userEvent.type(screen.getByRole('textbox', { name: 'What it remembers' }), 'x');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await expect(await screen.findByText(/with that name already/)).toBeInTheDocument();
  },
};

/** Nothing is forgotten before it is asked. */
export const Forgets: Story = {
  play: async ({ args }) => {
    await choose('coffee', 'Forget');
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }),
    );
    await closed();
    await expect(api.deleteMemory).not.toHaveBeenCalled();
    await choose('coffee', 'Forget');
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Forget' }),
    );
    await expect(api.deleteMemory).toHaveBeenCalledWith(args.gatewayUrl, mira.id, 'coffee', 1);
    await closed();
    await waitFor(() => expect(screen.queryByText('coffee')).toBeNull());
  },
};

export const More: Story = {
  beforeEach: () => {
    mocked(api.listMemories).mockImplementation(async (_url, _id, { cursor }) =>
      cursor
        ? { items: [memory('second', 'From the next page.')], nextCursor: null }
        : { items: [memory('first', 'From the first page.')], nextCursor: 'first' },
    );
  },
  play: async () => {
    await userEvent.click(await screen.findByRole('button', { name: 'Show more' }));
    await expect(await screen.findByText('second')).toBeVisible();
    await expect(screen.getByText('first')).toBeVisible();
    await expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
  },
};

export const CouldNotBeRead: Story = {
  beforeEach: () => {
    mocked(api.listMemories).mockRejectedValue(new Error('The gateway is away.'));
  },
  play: async () => {
    const alert = await screen.findByRole('alert', {}, { timeout: 15_000 });
    await expect(alert).toHaveTextContent('The gateway is away.');
    mocked(api.listMemories).mockResolvedValue({ items: held, nextCursor: null });
    await userEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    await expect(await screen.findByText('coffee')).toBeVisible();
  },
};
