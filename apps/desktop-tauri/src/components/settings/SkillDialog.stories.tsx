import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fireEvent, fn, mocked, screen, userEvent } from 'storybook/test';
import { builtin, skill } from '../../storybook/skills';
import { SkillDialog } from './SkillDialog';

const meta = {
  title: 'Components/Settings/Skill Dialog',
  component: SkillDialog,
  args: {
    open: true,
    skill: null,
    busy: false,
    onCreate: fn(),
    onUpdate: fn(),
    onOpenChange: fn(),
  },
} satisfies Meta<typeof SkillDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

/** It is told as the file it is. Nothing typed in the line that says when becomes another field. */
export const Makes: Story = {
  play: async ({ args }) => {
    const create = await screen.findByRole('button', { name: 'Create' });
    await userEvent.type(screen.getByRole('textbox', { name: 'Name' }), 'Release Notes');
    await userEvent.type(
      screen.getByRole('textbox', { name: 'When to use it' }),
      'Use it "when": asked',
    );
    await expect(create).toBeDisabled();
    await userEvent.type(
      screen.getByRole('textbox', { name: 'Instructions' }),
      'Be brief.{Enter}---{Enter}Be kind.',
    );
    await userEvent.click(create);
    await expect(args.onCreate).toHaveBeenCalledWith(
      '---\nname: release-notes\ndescription: "Use it "when": asked"\n---\n\nBe brief.\n---\nBe kind.\n',
    );
  },
};

/** What the dialog has no field for is kept. */
export const Changes: Story = {
  args: { skill: skill({ license: 'MIT', requiresTools: ['shell', 'web_*'] }) },
  play: async ({ args }) => {
    const save = await screen.findByRole('button', { name: 'Save' });
    await expect(save).toBeDisabled();
    await expect(screen.queryByRole('textbox', { name: 'Name' })).toBeNull();
    await userEvent.type(screen.getByRole('textbox', { name: 'Instructions' }), ' Then stop.');
    await userEvent.click(save);
    await expect(args.onUpdate).toHaveBeenCalledWith({
      name: 'weekly-report',
      expectedVersion: 2,
      markdown:
        '---\nname: weekly-report\ndescription: "Use when asked for the weekly report."\n' +
        'license: MIT\nrequires-tools: [shell, web_*]\n---\n\n' +
        '# Weekly report\n\nStart from the numbers. Then stop.\n',
    });
  },
};

/** One that is not theirs to change is there to be read. */
export const Reads: Story = {
  args: { skill: builtin({ instructions: '# About Jian\n\nIt has **agents**.' }) },
  play: async ({ args }) => {
    await expect(await screen.findByText('agents')).toBeInTheDocument();
    await expect(screen.queryByRole('textbox')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    await expect(args.onOpenChange).toHaveBeenCalledWith(false);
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
  play: async ({ args }) => {
    await expect(await screen.findByRole('status')).toHaveTextContent('The gateway is away.');
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    await expect(args.onOpenChange).toHaveBeenCalledWith(false);
  },
};

/** It is as long as who writes it makes it. */
export const VeryLong: Story = {
  args: { skill: skill({ instructions: 'x'.repeat(60_000) }) },
  play: async ({ args }) => {
    const field = await screen.findByRole('textbox', { name: 'Instructions' });
    await expect(field).not.toHaveAttribute('maxlength');
    fireEvent.change(field, { target: { value: 'y'.repeat(90_000) } });
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await expect(mocked(args.onUpdate).mock.lastCall?.[0].markdown).toContain('y'.repeat(90_000));
  },
};

export const Long: Story = {
  args: { skill: skill({ instructions: 'One step of it.\n\n'.repeat(80) }) },
};
