import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn } from 'storybook/test';
import { type ComposerSuggestion, ComposerSuggestions } from './ComposerSuggestions';

const items: ComposerSuggestion[] = [
  {
    id: '/compact',
    title: 'Compact',
    description: 'Summarize older context and keep recent conversation available.',
    kind: 'command',
    action: { type: 'compact' },
  },
  {
    id: '$jian-frontend',
    title: 'jian-frontend',
    description: 'Build frontend changes using the established Jian patterns.',
    kind: 'skill',
    action: { type: 'select-skill' },
  },
];

const meta = {
  title: 'Components/Composer suggestions',
  component: ComposerSuggestions,
  args: { id: 'suggestions', items, activeIndex: 0, onHighlight: fn(), onSelect: fn() },
  render: (args) => (
    <div className="relative mt-72 w-lg max-w-[calc(100vw-3rem)] bg-canvas">
      <ComposerSuggestions {...args} />
    </div>
  ),
} satisfies Meta<typeof ComposerSuggestions>;

export default meta;
type Story = StoryObj<typeof meta>;

export const CommandsAndSkills: Story = {
  play: async ({ args, canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole('option', { name: /Compact Summarize/ }));
    await expect(args.onHighlight).toHaveBeenCalledWith(0);
    await expect(args.onSelect).not.toHaveBeenCalled();
  },
};

export const LoadingSkills: Story = {
  args: { items: [], notice: 'Loading skills...' },
};

export const SkillsUnavailable: Story = {
  args: {
    items: [],
    notice: 'Could not load skills. Check the gateway connection and try again.',
  },
};

export const MoreSkillsAvailable: Story = {
  args: {
    items: items.filter((item) => item.kind === 'skill'),
    notice: 'Workspace skill search reached its limit.',
  },
};
