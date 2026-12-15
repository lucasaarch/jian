import type { Meta, StoryObj } from '@storybook/react-vite';
import { Bell, Puzzle, Settings } from 'lucide-react';
import { expect, screen, userEvent, waitFor, within } from 'storybook/test';
import { RailButton } from '../shell/RailButton';
import { Tooltip } from './Tooltip';

const meta = {
  title: 'Components/Tooltip',
  component: Tooltip,
  decorators: [
    (Story) => (
      <div className="grid min-h-48 place-items-center p-12 text-ink">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Tooltip>;

export default meta;

type Story = StoryObj<typeof meta>;

const trigger = (name: string) => (
  <button type="button" className="rounded-lg bg-glass-hover px-3 py-2 text-sm">
    {name}
  </button>
);

const gone = () => expect(screen.queryByRole('tooltip')).toBeNull();

export const Default: Story = {
  args: { label: 'Plugins', children: trigger('Hover me') },
  play: async ({ canvasElement }) => {
    const button = within(canvasElement).getByRole('button');
    await userEvent.hover(button);
    await screen.findByRole('tooltip', {}, { timeout: 3000 });
    await userEvent.keyboard('{Escape}');
    await waitFor(gone);
    await userEvent.unhover(button);
    button.focus();
    await waitFor(() => expect(screen.getByRole('tooltip')).toBeVisible(), { timeout: 3000 });
    await userEvent.keyboard('{Escape}');
    await waitFor(gone);
  },
};

export const WithShortcut: Story = {
  args: { label: 'Settings', shortcut: '⌘,', side: 'right', children: trigger('Settings') },
  tags: ['!test'],
};

export const Sides: Story = {
  args: { label: 'Side', children: trigger('x') },
  render: () => (
    <div className="flex gap-6">
      {(['top', 'right', 'bottom', 'left'] as const).map((side) => (
        <Tooltip key={side} label={`On the ${side}`} side={side}>
          {trigger(side)}
        </Tooltip>
      ))}
    </div>
  ),
  tags: ['!test'],
};

export const RailButtons: Story = {
  args: { label: 'Rail', children: trigger('x') },
  render: () => (
    <div className="flex w-12 flex-col gap-1 rounded-2xl border border-glass-edge p-1.5">
      <RailButton icon={Bell} label="Notifications" onClick={() => {}} />
      <RailButton icon={Puzzle} label="Plugins" onClick={() => {}} />
      <RailButton icon={Settings} label="Settings" shortcut="⌘," onClick={() => {}} />
    </div>
  ),
  tags: ['!test'],
};
