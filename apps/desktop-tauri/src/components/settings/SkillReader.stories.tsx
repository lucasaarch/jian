import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, screen, userEvent } from 'storybook/test';
import { builtin, imported, skill } from '../../storybook/skills';
import { SkillReader } from './SkillReader';

const meta = {
  title: 'Components/Settings/Skill Reader',
  component: SkillReader,
  args: { open: true, skill: skill(), onEdit: fn(), onOpenChange: fn() },
} satisfies Meta<typeof SkillReader>;

export default meta;
type Story = StoryObj<typeof meta>;

/** One that comes with Jian is there to be read. */
export const Reads: Story = {
  args: { skill: builtin({ instructions: '# About Jian\n\nIt has\n**agents**.' }) },
  play: async ({ args }) => {
    // A file's line ends where it was wrapped: it is no new line here.
    await expect((await screen.findByText('agents')).closest('p')?.querySelector('br')).toBeNull();
    await expect(screen.getByRole('region', { name: 'When to use it' })).toBeInTheDocument();
    await expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    await expect(args.onOpenChange).toHaveBeenCalled();
  },
};

export const OnesOwn: Story = {
  play: async ({ args }) => {
    await userEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    await expect(args.onEdit).toHaveBeenCalledOnce();
  },
};

export const NotReadYet: Story = {
  args: { skill: undefined },
  play: async () => {
    await expect(await screen.findByRole('status')).toHaveTextContent('Reading it…');
  },
};

export const CouldNotBeRead: Story = {
  args: { skill: undefined, trouble: 'The gateway is away.' },
  play: async () => {
    await expect(await screen.findByRole('status')).toHaveTextContent('The gateway is away.');
  },
};

export const Long: Story = {
  args: {
    skill: imported({
      name: 'a-skill-with-a-name-that-goes-on-for-as-long-as-a-name-may-go-on',
      description: 'Use when there is a lot to say of when it is used. '.repeat(12),
      instructions: `# The whole of it\n\nIt says what is done.\n\n## A part\n\n${'- One step of it, wrapped as\n  a file is.\n'.repeat(40)}`,
    }),
  },
};
