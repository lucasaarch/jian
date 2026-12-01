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

const places = [
  ['example/skills', { repo: 'example/skills', path: null, gitRef: null }],
  [' https://github.com/example/skills/ ', { repo: 'example/skills', path: null, gitRef: null }],
  ['github.com/example/skills.git', { repo: 'example/skills', path: null, gitRef: null }],
  [
    'https://github.com/example/skills/tree/main/writing/changelog?tab=readme#top',
    { repo: 'example/skills', path: 'writing/changelog', gitRef: 'main' },
  ],
  [
    'https://github.com/example/skills/blob/v1.2/changelog/SKILL.md',
    { repo: 'example/skills', path: 'changelog/SKILL.md', gitRef: 'v1.2' },
  ],
  [
    'https://github.com/example/skills/tree/main',
    { repo: 'example/skills', path: null, gitRef: 'main' },
  ],
] as const;

/** A name or a link, as either is at hand. */
export const Takes: Story = {
  play: async ({ args }) => {
    const field = await screen.findByRole('textbox', { name: 'Where it is' });
    for (const [typed, source] of places) {
      await userEvent.clear(field);
      await userEvent.type(field, typed);
      await userEvent.click(screen.getByRole('button', { name: 'Import' }));
      await expect(mocked(args.onImport).mock.lastCall).toEqual([source]);
    }
  },
};

export const Refuses: Story = {
  play: async ({ args }) => {
    const field = await screen.findByRole('textbox', { name: 'Where it is' });
    const button = screen.getByRole('button', { name: 'Import' });
    await expect(button).toBeDisabled();
    for (const typed of [
      'example',
      'https://example.com/example/skills',
      'example/skills/issues/4',
      'example/ski lls',
    ]) {
      await userEvent.clear(field);
      await userEvent.type(field, typed);
      await expect(button).toBeDisabled();
      await expect(screen.getByRole('alert')).toHaveTextContent('That is no place on GitHub.');
    }
    await expect(args.onImport).not.toHaveBeenCalled();
  },
};
