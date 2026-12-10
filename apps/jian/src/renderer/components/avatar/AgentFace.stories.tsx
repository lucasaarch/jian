import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, waitFor } from 'storybook/test';
import { encodeBot } from '../../lib/bot/descriptor';
import { AgentFace } from './AgentFace';

const meta = {
  title: 'Components/Agent Face',
  component: AgentFace,
  args: {
    agent: {
      name: 'Mira',
      avatar: encodeBot({
        shape: 'cat',
        color: 'mint',
        eyes: 'wide',
        iris: 'amber',
        hat: 'beanie',
        glasses: 'none',
      }),
    },
    className: 'size-28',
  },
} satisfies Meta<typeof AgentFace>;

export default meta;
type Story = StoryObj<typeof meta>;

async function expectPaintedFaces(container: HTMLElement, count: number) {
  const portraits = [...container.querySelectorAll('canvas')];
  await expect(portraits).toHaveLength(count);
  await waitFor(
    () => {
      for (const portrait of portraits) {
        const center = portrait
          .getContext('2d')
          ?.getImageData(portrait.width / 2, portrait.height / 2, 1, 1);
        expect(center?.data[3]).toBeGreaterThan(0);
      }
    },
    { timeout: 3_000 },
  );
}

export const Hero: Story = {
  args: { pettable: true },
  play: async ({ canvasElement }) => expectPaintedFaces(canvasElement, 1),
};

export const Sidebar: Story = {
  args: { className: 'size-7', live: true },
  render: (args) => (
    <ul className="grid gap-3 text-sm text-ink">
      <li className="flex items-center gap-2.5">
        <AgentFace {...args} />
        {args.agent.name}
      </li>
      <li className="flex items-center gap-2.5">
        <AgentFace {...args} agent={{ name: 'Theo', avatar: null }} />
        Theo
      </li>
    </ul>
  ),
  play: async ({ canvasElement }) => expectPaintedFaces(canvasElement, 2),
};

export const Moods: Story = {
  render: (args) => (
    <div className="flex flex-wrap gap-8 text-center text-xs text-muted">
      {(['idle', 'thinking', 'talking', 'down'] as const).map((mood) => (
        <div key={mood} className="grid gap-2">
          <AgentFace {...args} mood={mood} />
          {mood}
        </div>
      ))}
    </div>
  ),
  play: async ({ canvasElement }) => expectPaintedFaces(canvasElement, 4),
};
