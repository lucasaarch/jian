import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect } from 'storybook/test';
import { AgentFace } from './AgentFace';
import type { Mood } from './bot/botLife';

const meta = {
  title: 'Components/Agent Face',
  component: AgentFace,
  args: {
    agent: {
      name: 'Mira',
      avatar: 'bot:shape=cat&color=mint&eyes=wide&iris=black&hat=none&glasses=none',
    },
    className: 'size-28',
  },
} satisfies Meta<typeof AgentFace>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Still: Story = {
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector('.size-28')).toBeInTheDocument();
  },
};

const moods: Mood[] = ['idle', 'thinking', 'talking', 'down'];

export const EachMood: Story = {
  render: (args) => (
    <div className="flex flex-wrap gap-8 text-center text-xs text-muted">
      {moods.map((mood) => (
        <div key={mood} className="grid gap-2">
          <AgentFace {...args} mood={mood} />
          {mood}
        </div>
      ))}
    </div>
  ),
};

/** An agent from before there were bots has one all the same. */
export const WithNone: Story = { args: { agent: { name: 'Theo', avatar: null } } };

export const Small: Story = { args: { className: 'size-7' } };
