import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, mocked, screen, userEvent } from 'storybook/test';
import { ImportSkillDialog } from './ImportSkillDialog';

const meta = {
  title: 'Components/Settings/Import Skill Dialog',
  component: ImportSkillDialog,
  args: { open: true, busy: false, onImport: fn(), onOpenChange: fn() },
} satisfies Meta<typeof ImportSkillDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

const url = 'https://git.example.com/team/skills.git';

/** An address, and where in it, as each is at hand. */
export const Takes: Story = {
  play: async ({ args }) => {
    const field = await screen.findByRole('textbox', { name: 'Repository' });
    await userEvent.type(field, ` ${url} `);
    await userEvent.click(screen.getByRole('button', { name: 'Import' }));
    await expect(mocked(args.onImport).mock.lastCall).toEqual([
      { url, path: null, reference: null },
    ]);
    await userEvent.type(screen.getByRole('textbox', { name: 'Folder' }), 'writing/changelog');
    await userEvent.type(screen.getByRole('textbox', { name: 'Branch, tag or commit' }), 'v1.2');
    await userEvent.click(screen.getByRole('button', { name: 'Import' }));
    await expect(mocked(args.onImport).mock.lastCall).toEqual([
      { url, path: 'writing/changelog', reference: 'v1.2' },
    ]);
  },
};

export const Refuses: Story = {
  play: async ({ args }) => {
    const field = await screen.findByRole('textbox', { name: 'Repository' });
    const button = screen.getByRole('button', { name: 'Import' });
    await expect(button).toBeDisabled();
    for (const typed of [
      'example',
      'http://git.example.com/team/skills',
      'ssh://git@git.example.com/team/skills',
      'git@git.example.com:team/skills.git',
      'https://user:pass@git.example.com/team/skills',
    ]) {
      await userEvent.clear(field);
      await userEvent.type(field, typed);
      await expect(button).toBeDisabled();
      await expect(screen.getByRole('alert')).toHaveTextContent('That is not an https:// address.');
    }
    await expect(args.onImport).not.toHaveBeenCalled();
  },
};
