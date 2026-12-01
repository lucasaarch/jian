import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, mocked, screen, userEvent, waitFor } from 'storybook/test';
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
  args: { gatewayUrl: '', agent: mira, onBack: fn(), onManage: fn() },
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
    await waitFor(() => expect(sign('about-jian')).toBeChecked());
    await expect(sign('weekly-report')).not.toBeChecked();
    await userEvent.click(sign('weekly-report'));
    await expect(api.setAgentSkill).toHaveBeenLastCalledWith(
      args.gatewayUrl,
      mira.id,
      'weekly-report',
      true,
    );
    await waitFor(() => expect(sign('weekly-report')).toBeChecked());
    await userEvent.click(sign('about-jian'));
    await waitFor(() => expect(sign('about-jian')).not.toBeChecked());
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

export const NoneOfTheirOwn: Story = {
  beforeEach: () => {
    held = [{ ...builtin(), enabled: true }];
  },
  play: async () => {
    await expect(await screen.findByText(/^There are none of your own yet/)).toBeVisible();
  },
};

/** Off for every agent, it is not this one's to have, and what was chosen for it is kept. */
export const OffForAll: Story = {
  beforeEach: () => {
    held = [{ ...builtin({ available: false }), enabled: true }];
  },
  play: async () => {
    const sign = await screen.findByRole('switch', { name: 'about-jian' });
    await expect(sign).not.toBeChecked();
    await expect(sign).toHaveAttribute('aria-disabled', 'true');
  },
};
