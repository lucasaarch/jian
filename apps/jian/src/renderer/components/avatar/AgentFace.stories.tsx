import type { Meta, StoryObj } from '@storybook/react-vite';
import { encodeBot } from '../../lib/bot/descriptor';
import { AgentFace } from './AgentFace';

const meta = {
  title: 'Components/Agent Face',
  tags: ['!test'],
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

export const Hero: Story = {
  args: { pettable: true },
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
};
