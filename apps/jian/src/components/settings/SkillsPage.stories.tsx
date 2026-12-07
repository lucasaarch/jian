import type { SkillView } from '@jian/protocol';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, mocked, screen, userEvent, waitFor, within } from 'storybook/test';
import * as api from '../../platform/skillsApi';
import { choose, closed } from '../../storybook/settings';
import { builtin, imported, skill } from '../../storybook/skills';
import { mockThreads } from '../../storybook/threads';
import { Shell } from '../shell/Shell';
import { SkillsPage } from './SkillsPage';

let gateways = 0;
let held: SkillView[] = [];

const meta = {
  title: 'Components/Settings/Skills Page',
  component: SkillsPage,
  args: { gatewayUrl: '', onOpenSkill: () => {} },
  render: (args) => {
    const [name, setName] = useState<string | undefined>();
    return (
      <SkillsPage {...args} skillName={name} onOpenSkill={(next) => setName(next ?? undefined)} />
    );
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

export const Some: Story = {};

export const InstalledPluginSkills: Story = {
  beforeEach: () => {
    const installed = {
      installId: 'install-research',
      plugin: 'research',
      name: 'summarize',
      description: 'Summarize trustworthy sources.',
    };
    mocked(api.listSkills).mockResolvedValue({ items: held, limit: 60, pluginSkills: [installed] });
    mocked(api.readPluginSkill).mockResolvedValue({
      ...installed,
      instructions: '# Summarize\n\nCompare the evidence first.',
    });
  },
  play: async () => {
    const group = await screen.findByRole('region', { name: 'research' });
    await userEvent.click(within(group).getByRole('button', { name: 'summarize from research' }));
    await expect(await screen.findByText('Compare the evidence first.')).toBeVisible();
    await expect(screen.getByText('From research')).toBeVisible();
    await expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
  },
};

export const CreditsTheCreatingAgent: Story = {
  beforeEach: () => {
    held = [skill({ createdBy: 'Mira' })];
  },
  play: async () => {
    await waitFor(() => expect(screen.getByText('Skill · By Mira')).toBeVisible());
    await userEvent.click(screen.getByRole('button', { name: 'weekly-report' }));
    await expect(await screen.findByText('By Mira')).toBeVisible();
  },
};

export const SearchesByNameAndDescription: Story = {
  play: async ({ canvas }) => {
    const search = canvas.getByRole('searchbox', { name: 'Search skills' });
    await userEvent.type(search, 'written up');
    await expect(await canvas.findByRole('button', { name: 'changelog' })).toBeVisible();
    await expect(canvas.queryByRole('heading', { name: 'Built in' })).toBeNull();
    await userEvent.clear(search);
    await userEvent.type(search, 'ABOUT-JIAN');
    await expect(canvas.getByRole('button', { name: 'about-jian' })).toBeVisible();
    await expect(canvas.queryByRole('heading', { name: 'Yours' })).toBeNull();
    await userEvent.type(search, '-missing');
    await expect(canvas.getByText('No skill matches.')).toBeVisible();
  },
};

async function addSkill(action: 'Create skill' | 'Import') {
  await userEvent.click(await screen.findByRole('button', { name: 'New Skill' }));
  await userEvent.click(await screen.findByRole('menuitem', { name: action }));
}

export const NoneOfTheirOwn: Story = {
  beforeEach: () => {
    held = [builtin()];
  },
};

/** What comes with Jian is read, and is not changed or taken away. */
export const BuiltIn: Story = {
  play: async () => {
    await userEvent.click(await screen.findByRole('button', { name: 'about-jian' }));
    await expect(await screen.findByRole('heading', { name: 'about-jian' })).toBeVisible();
    await expect(await screen.findByText('By Jian')).toBeVisible();
    await expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    await expect(screen.queryByRole('dialog')).toBeNull();
  },
};

/** One's own is read by its name, and changed from there. */
export const ReadsAndEdits: Story = {
  play: async () => {
    await userEvent.click(await screen.findByRole('button', { name: 'changelog' }));
    await expect(await screen.findByRole('heading', { name: 'changelog' })).toBeVisible();
    await expect(await screen.findByText('From https://git.example.com/skills.git')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Edit' }));
    await expect(await screen.findByRole('textbox', { name: 'Instructions' })).toBeInTheDocument();
  },
};

export const SwitchesOff: Story = {
  play: async ({ args }) => {
    const sign = (name: string) => screen.getByRole('switch', { name });
    await screen.findByRole('button', { name: 'about-jian' });
    await expect(screen.queryByRole('switch', { name: 'about-jian' })).toBeNull();
    await userEvent.click(sign('weekly-report'));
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
    await addSkill('Create skill');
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
    await addSkill('Create skill');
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
    await addSkill('Import');
    const dialog = await screen.findByRole('dialog', { name: 'Import a skill' });
    await userEvent.type(
      within(dialog).getByRole('textbox', { name: 'Repository' }),
      'https://git.example.com/skills.git',
    );
    await userEvent.click(within(dialog).getByRole('button', { name: 'Import' }));
    await expect(api.importSkill).toHaveBeenCalledWith(args.gatewayUrl, {
      url: 'https://git.example.com/skills.git',
      path: null,
      reference: null,
    });
    await closed();
    await expect(await screen.findByText('brought was imported.')).toBeInTheDocument();
    await expect(await screen.findByRole('button', { name: 'brought' })).toBeInTheDocument();
  },
};

export const BringsInAgain: Story = {
  beforeEach: () => {
    mocked(api.importSkill).mockResolvedValue(imported({ version: 2 }));
  },
  play: async ({ args }) => {
    await choose('changelog', 'Bring in again');
    await expect(api.importSkill).toHaveBeenCalledWith(args.gatewayUrl, {
      url: 'https://git.example.com/skills.git',
      path: 'changelog',
      reference: 'main',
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
