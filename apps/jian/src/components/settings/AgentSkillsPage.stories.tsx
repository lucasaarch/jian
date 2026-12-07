import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, mocked, screen, userEvent, waitFor } from 'storybook/test';
import * as marketplaces from '../../platform/marketplacesApi';
import * as api from '../../platform/skillsApi';
import { mira, PageRoom } from '../../storybook/settings';
import { builtin, skill } from '../../storybook/skills';
import { mockThreads } from '../../storybook/threads';
import { AgentSkillsPage } from './AgentSkillsPage';

let gateways = 0;
let held = [
  { ...builtin(), enabled: true },
  { ...skill(), enabled: false },
];

const meta = {
  title: 'Components/Settings/Agent Skills Page',
  component: AgentSkillsPage,
  args: { gatewayUrl: '', agent: mira, onBack: fn(), onManage: fn(), onOpenSkill: fn() },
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
    args.gatewayUrl = `http://agent-skills-${gateways}.test`;
    mockThreads();
    held = [
      { ...builtin(), enabled: true },
      { ...skill(), enabled: false },
    ];
    mocked(api.listAgentSkills).mockImplementation(async () => ({ items: held }));
    mocked(marketplaces.listAgentPluginSkills).mockResolvedValue({ items: [] });
    mocked(api.setAgentSkill).mockReset();
    mocked(api.setAgentSkill).mockImplementation(async (_url, _id, name, enabled) => {
      held = held.map((one) => (one.name === name ? { ...one, enabled } : one));
      return { ...skill(), enabled };
    });
  },
} satisfies Meta<typeof AgentSkillsPage>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Chooses: Story = {
  play: async ({ args }) => {
    const sign = (name: string) => screen.getByRole('switch', { name });
    await screen.findByRole('button', { name: 'about-jian' });
    await expect(screen.queryByRole('switch', { name: 'about-jian' })).toBeNull();
    await expect(sign('weekly-report')).not.toBeChecked();
    await userEvent.click(sign('weekly-report'));
    await expect(api.setAgentSkill).toHaveBeenLastCalledWith(
      args.gatewayUrl,
      mira.id,
      'weekly-report',
      true,
    );
    await waitFor(() => expect(sign('weekly-report')).toBeChecked());
    await userEvent.click(screen.getByRole('button', { name: 'Read about-jian' }));
    await expect(args.onOpenSkill).toHaveBeenCalledWith('about-jian');
    await userEvent.click(screen.getByRole('button', { name: 'Manage skills' }));
    await expect(args.onManage).toHaveBeenCalledOnce();
    await userEvent.click(screen.getByRole('button', { name: 'Mira' }));
    await expect(args.onBack).toHaveBeenCalledOnce();
  },
};

export const StaysOff: Story = {
  beforeEach: () => {
    mocked(api.setAgentSkill).mockRejectedValue(new Error('It could not be kept.'));
  },
  play: async () => {
    await userEvent.click(await screen.findByRole('switch', { name: 'weekly-report' }));
    await expect(await screen.findByText('It could not be kept.')).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole('switch', { name: 'weekly-report' })).not.toBeChecked(),
    );
  },
};

export const DisablesAnInstalledPluginSkill: Story = {
  beforeEach: () => {
    const installed = {
      installId: 'install-research',
      name: 'research:summarize',
      plugin: 'research',
      skill: 'summarize',
      description: 'Summarize trustworthy sources.',
      enabled: true,
    };
    mocked(marketplaces.listAgentPluginSkills).mockResolvedValue({ items: [installed] });
    mocked(marketplaces.setAgentPluginSkill).mockImplementation(
      async (_url, _id, _install, _name, enabled) => {
        const updated = { ...installed, enabled };
        mocked(marketplaces.listAgentPluginSkills).mockResolvedValue({ items: [updated] });
        return updated;
      },
    );
  },
  play: async ({ args }) => {
    const sign = await screen.findByRole('switch', { name: 'research:summarize' });
    await expect(sign).toBeChecked();
    await userEvent.click(sign);
    await expect(marketplaces.setAgentPluginSkill).toHaveBeenCalledWith(
      args.gatewayUrl,
      mira.id,
      'install-research',
      'summarize',
      false,
    );
    await waitFor(() => expect(sign).not.toBeChecked());
  },
};

export const NoneOfTheirOwn: Story = {
  beforeEach: () => {
    held = [{ ...builtin(), enabled: true }];
  },
};

/** Off for every agent, it is not this one's to have, and what was chosen for it is kept. */
export const OffForAll: Story = {
  beforeEach: () => {
    held = [{ ...skill({ available: false }), enabled: true }];
  },
  play: async () => {
    const sign = await screen.findByRole('switch', { name: 'weekly-report' });
    await expect(sign).not.toBeChecked();
    await expect(sign).toHaveAttribute('aria-disabled', 'true');
  },
};
