import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, screen, userEvent, within } from 'storybook/test';
import { builtin, imported, skill } from '../../storybook/skills';
import { Shell } from '../shell/Shell';
import { SkillDetailPage } from './SkillDetailPage';

const meta = {
  title: 'Components/Settings/Skill Detail Page',
  component: SkillDetailPage,
  args: {
    name: 'weekly-report',
    skill: skill(),
    onEdit: fn(),
    onBack: fn(),
    onRetry: fn(),
  },
  parameters: { layout: 'fullscreen' },
  decorators: [
    (Story) => (
      <div className="h-dvh">
        <Shell>
          <Story />
        </Shell>
      </div>
    ),
  ],
} satisfies Meta<typeof SkillDetailPage>;

export default meta;
type Story = StoryObj<typeof meta>;

export const BuiltIn: Story = {
  args: {
    name: 'about-jian',
    skill: builtin({ instructions: '# About Jian\n\nIt has\n**agents**.' }),
  },
  play: async () => {
    const markdown = screen.getByRole('article', { name: 'Skill instructions' });
    await expect(within(markdown).getByRole('heading', { name: 'About Jian' })).toBeVisible();
    const word = within(markdown).getByText('agents');
    await expect(word.tagName).toBe('STRONG');
    await expect(word.closest('p')?.querySelector('br')).toBeNull();
    await expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
  },
};

export const Yours: Story = {
  play: async ({ args }) => {
    await userEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    await expect(args.onEdit).toHaveBeenCalledOnce();
  },
};

export const Loading: Story = {
  args: { skill: undefined },
};

export const Failed: Story = {
  args: { skill: undefined, trouble: 'The gateway is away.' },
};

export const Long: Story = {
  args: {
    name: 'changelog',
    skill: imported({
      description: 'Use when there is a lot to say of when it is used. '.repeat(12),
      instructions: `# The whole of it\n\nIt says what is done.\n\n## A part\n\n${'- One step of it, wrapped as\n  a file is.\n'.repeat(40)}`,
    }),
  },
};
