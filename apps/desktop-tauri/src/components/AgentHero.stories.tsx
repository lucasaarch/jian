import type { AgentSummary } from '@jian/protocol';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, screen, waitFor } from 'storybook/test';
import { AgentHero } from './AgentHero';

const agent: AgentSummary = {
  id: 'agent-synthetic-1',
  name: 'Mira',
  description: 'A thoughtful partner for everyday work.',
  avatar: 'bot:shape=cat&color=mint&eyes=wide&iris=black&hat=none&glasses=none',
  visibility: 'private',
  createdBy: 'owner-synthetic',
  canManage: true,
  role: 'developer',
  instructions: null,
  viewers: null,
  archived: false,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

const meta = {
  title: 'Components/Agent Hero',
  component: AgentHero,
  args: { agent, place: 'shell', faceClassName: 'size-32 text-5xl font-semibold' },
  parameters: { layout: 'fullscreen' },
  decorators: [
    (Story) => (
      <div className="grid min-h-dvh place-items-center bg-canvas px-5 text-ink">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof AgentHero>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Its name has the focus: it is what there is to be read. */
export const InTheShell: Story = {
  play: async () => {
    await expect(await screen.findByRole('heading', { name: 'Mira' })).toHaveFocus();
  },
};

export const Arriving: Story = { args: { place: 'arrival', release: 1.4 } };

/** A long name is in one line and within its room. */
export const LongName: Story = {
  args: { agent: { ...agent, name: 'Maximiliana Wintersmith' } },
  play: async () => {
    const name = await screen.findByRole('heading');
    // Until the hero's font is there, a wider one stands in for it.
    await waitFor(() => expect(name.scrollWidth).toBeLessThanOrEqual(name.clientWidth + 1));
  },
};
