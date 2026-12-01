import type { SkillView } from '@jian/protocol';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, mocked, screen, userEvent, waitFor, within } from 'storybook/test';
import * as api from '../../platform/skillsApi';
import { choose, closed, PageRoom } from '../../storybook/settings';
import { builtin, imported, skill } from '../../storybook/skills';
import { mockThreads } from '../../storybook/threads';
import { SkillsPage } from './SkillsPage';

let gateways = 0;
let held: SkillView[] = [];

const meta = {
  title: 'Components/Settings/Skills Page',
  component: SkillsPage,
  args: { gatewayUrl: '' },
  parameters: { layout: 'fullscreen' },
  decorators: [
    (Story) => (
      <PageRoom>
        <Story />
      </PageRoom>
    ),
  ],
  beforeEach: ({ args }) => {
    gateways += 1;
    args.gatewayUrl = `http://skills-${gateways}.test`;
    mockThreads();
    held = [builtin(), skill(), imported()];
    mocked(api.listSkills).mockImplementation(async () => ({ items: held, limit: 60 }));
    mocked(api.readSkill).mockReset();
    mocked(api.readSkill).mockImplementation(async (_url, name) => {
      const found = held.find((one) => one.name === name);
      if (!found) throw new Error('there is no such skill');
      return found;
    });
    mocked(api.createSkill).mockReset();
    mocked(api.createSkill).mockImplementation(async () => {
      held = [...held, skill({ name: 'release-notes' })];
      return skill({ name: 'release-notes' });
    });
    mocked(api.updateSkill).mockReset();
    mocked(api.updateSkill).mockImplementation(async () => skill({ version: 3 }));
    mocked(api.importSkill).mockReset();
    mocked(api.importSkill).mockImplementation(async () => {
      const now = imported({ name: 'brought', instructions: 'Read me first.' });
      held = [...held, now];
      return now;
    });
    mocked(api.switchSkill).mockReset();
    mocked(api.switchSkill).mockImplementation(async (_url, name, available) => {
      held = held.map((one) => (one.name === name ? { ...one, available } : one));
      return skill({ name, available });
    });
    mocked(api.deleteSkill).mockReset();
    mocked(api.deleteSkill).mockImplementation(async (_url, name) => {
      held = held.filter((one) => one.name !== name);
      return null;
    });
  },
} satisfies Meta<typeof SkillsPage>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Some: Story = {
  play: async () => {
    const own = await screen.findByRole('region', { name: 'Yours' });
    await expect(within(own).getByText('changelog')).toBeVisible();
    // Its name is all that is said of it here.
    await expect(screen.queryByText(/^Use when/)).toBeNull();
    const come = screen.getByRole('region', { name: 'Built in' });
    await expect(within(come).getByText('about-jian')).toBeVisible();
  },
};

export const NoneOfTheirOwn: Story = {
  beforeEach: () => {
    held = [builtin()];
  },
  play: async () => {
    await expect(await screen.findByText(/^None of your own yet/)).toBeVisible();
  },
};

/** What comes with Jian is read, and is not changed or taken away. */
export const BuiltIn: Story = {
  play: async () => {
    await userEvent.click(await screen.findByRole('button', { name: 'Read about-jian' }));
    const dialog = await screen.findByRole('dialog', { name: 'about-jian' });
    await expect(await within(dialog).findByText('Comes with Jian')).toBeInTheDocument();
    await expect(within(dialog).queryByRole('button', { name: 'Edit' })).toBeNull();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    await closed();
    await expect(screen.queryByRole('button', { name: 'More about about-jian' })).toBeNull();
  },
};

/** One's own is read by its name, and changed from there. */
export const ReadsAndEdits: Story = {
  play: async () => {
    await userEvent.click(await screen.findByRole('button', { name: 'changelog' }));
    const dialog = await screen.findByRole('dialog', { name: 'changelog' });
    await expect(
      await within(dialog).findByText('From example/skills on GitHub'),
    ).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Edit' }));
    await expect(await screen.findByRole('textbox', { name: 'Instructions' })).toBeInTheDocument();
  },
};

export const SwitchesOff: Story = {
  play: async ({ args }) => {
    const sign = (name: string) => screen.getByRole('switch', { name });
    await waitFor(() => expect(sign('about-jian')).toBeChecked());
    await userEvent.click(sign('about-jian'));
    await userEvent.click(sign('weekly-report'));
    await expect(sign('about-jian')).not.toBeChecked();
    await waitFor(() =>
      expect(api.switchSkill).toHaveBeenLastCalledWith(args.gatewayUrl, 'weekly-report', false),
    );
    await waitFor(() => expect(sign('weekly-report')).not.toBeChecked());
    await expect(sign('changelog')).toBeChecked();
  },
};

/** The gateway would not: it is as it was, and why is said. */
export const StaysOn: Story = {
  beforeEach: () => {
    mocked(api.switchSkill).mockRejectedValue(new Error('It could not be kept.'));
  },
  play: async () => {
    const sign = await screen.findByRole('switch', { name: 'weekly-report' });
    await userEvent.click(sign);
    await expect(await screen.findByText('It could not be kept.')).toBeInTheDocument();
    await waitFor(() => expect(sign).toBeChecked());
  },
};

export const Makes: Story = {
  play: async () => {
    await userEvent.click(await screen.findByRole('button', { name: 'New skill' }));
    await userEvent.type(await screen.findByRole('textbox', { name: 'Name' }), 'Release Notes');
    await userEvent.type(screen.getByRole('textbox', { name: 'When to use it' }), 'At a release.');
    await userEvent.type(screen.getByRole('textbox', { name: 'Instructions' }), 'Be brief.');
    await userEvent.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(api.createSkill).toHaveBeenCalledOnce());
    await closed();
    await expect(await screen.findByText('release-notes')).toBeVisible();
  },
};

export const CouldNotBeMade: Story = {
  beforeEach: () => {
    mocked(api.createSkill).mockRejectedValue(new Error('a built-in skill has the name coding'));
  },
  play: async () => {
    await userEvent.click(await screen.findByRole('button', { name: 'New skill' }));
    const name = await screen.findByRole('textbox', { name: 'Name' });
    await userEvent.type(name, 'coding');
    await userEvent.type(screen.getByRole('textbox', { name: 'When to use it' }), 'x');
    await userEvent.type(screen.getByRole('textbox', { name: 'Instructions' }), 'x');
    await userEvent.click(screen.getByRole('button', { name: 'Create' }));
    await expect(await screen.findByText(/a built-in skill has the name/)).toBeInTheDocument();
    await expect(name).toHaveValue('coding');
  },
};

export const Changes: Story = {
  play: async ({ args }) => {
    await choose('weekly-report', 'Edit');
    await userEvent.type(await screen.findByRole('textbox', { name: 'Instructions' }), ' More.');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await expect(api.updateSkill).toHaveBeenCalledWith(
      args.gatewayUrl,
      'weekly-report',
      expect.objectContaining({ expectedVersion: 2 }),
    );
    await closed();
  },
};

/** It is in the list, and nothing is opened. */
export const Imports: Story = {
  play: async ({ args }) => {
    await userEvent.click(await screen.findByRole('button', { name: 'Import' }));
    const dialog = await screen.findByRole('dialog', { name: 'Import a skill' });
    await userEvent.type(
      within(dialog).getByRole('textbox', { name: 'Where it is' }),
      'example/skills',
    );
    await userEvent.click(within(dialog).getByRole('button', { name: 'Import' }));
    await expect(api.importSkill).toHaveBeenCalledWith(args.gatewayUrl, {
      repo: 'example/skills',
      path: null,
      gitRef: null,
    });
    await closed();
    await expect(await screen.findByText('brought was imported.')).toBeInTheDocument();
    await expect(await screen.findByRole('button', { name: 'Read brought' })).toBeInTheDocument();
  },
};

export const BringsInAgain: Story = {
  beforeEach: () => {
    mocked(api.importSkill).mockResolvedValue(imported({ version: 2 }));
  },
  play: async ({ args }) => {
    await choose('changelog', 'Bring in again');
    await expect(api.importSkill).toHaveBeenCalledWith(args.gatewayUrl, {
      repo: 'example/skills',
      path: 'changelog',
      gitRef: 'main',
    });
    await expect(await screen.findByText('changelog has not changed.')).toBeInTheDocument();
  },
};

export const Deletes: Story = {
  play: async ({ args }) => {
    await choose('weekly-report', 'Delete');
    const ask = await screen.findByRole('dialog');
    await expect(api.deleteSkill).not.toHaveBeenCalled();
    await userEvent.click(within(ask).getByRole('button', { name: 'Delete' }));
    await expect(api.deleteSkill).toHaveBeenCalledWith(args.gatewayUrl, 'weekly-report');
    await closed();
    await waitFor(() => expect(screen.queryByText('weekly-report')).toBeNull());
  },
};
