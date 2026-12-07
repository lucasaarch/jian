import type { AgentConnectorView } from '@jian/protocol';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, mocked, screen, userEvent, waitFor, within } from 'storybook/test';
import * as marketplaceApi from '../../platform/marketplacesApi';
import * as api from '../../platform/mcpApi';
import * as plugins from '../../platform/pluginsApi';
import {
  agentServer,
  manyTools,
  mcpServer,
  miraServers,
  offeredTools,
  server,
} from '../../storybook/mcp';
import { choose, closed, mira, PageRoom } from '../../storybook/settings';
import { mockThreads } from '../../storybook/threads';
import { AgentPluginsPage } from './AgentPluginsPage';

let gateways = 0;
let held: AgentConnectorView[] = [];
let marketplaceSkillOn = true;

/** GitHub, connected for every agent: a native plugin's account, on for Mira until switched off. */
const github = () =>
  agentServer({ id: 'account-github', plugin: 'github', kind: 'token', name: 'GitHub' });

const meta = {
  title: 'Components/Settings/Agent Plugins Page',
  component: AgentPluginsPage,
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
    args.gatewayUrl = `http://agent-plugins-${gateways}.test`;
    mockThreads();
    held = [github(), ...miraServers()];
    mocked(marketplaceApi.listAgentPluginSkills).mockResolvedValue({ items: [] });
    mocked(marketplaceApi.setAgentPluginSkill).mockImplementation(
      async (_url, _agent, installId, skill, enabled) => ({
        installId,
        plugin: 'research',
        skill,
        name: `research:${skill}`,
        description: 'Summarize trustworthy sources.',
        enabled,
      }),
    );
    mocked(plugins.listAgentPlugins).mockImplementation(async () => ({ items: held }));
    mocked(plugins.setAgentPlugin).mockReset();
    mocked(plugins.setAgentPlugin).mockImplementation(async (_url, _agent, id, enabled) => {
      held = held.map((one) => (one.id === id ? { ...one, enabled } : one));
      return agentServer({ enabled });
    });
    // Which of them sign in is read from how the gateway describes them.
    mocked(api.listMcpServers).mockResolvedValue([
      mcpServer({ id: 'account-wiki-mira', name: 'Wiki', auth: 'headers' }),
      mcpServer({ id: 'account-notes-mira', name: 'Notes', auth: 'oauth' }),
    ]);
    mocked(plugins.listPluginTools).mockResolvedValue({ items: offeredTools });
    mocked(plugins.setPluginTools).mockReset();
    mocked(plugins.setPluginTools).mockImplementation(async (_url, _agent, id, tools) => {
      held = held.map((one) => (one.id === id ? { ...one, tools } : one));
      return agentServer({ tools });
    });
    mocked(api.createMcpServer).mockReset();
    mocked(api.createMcpServer).mockResolvedValue(server());
    mocked(api.deleteMcpServer).mockReset();
    mocked(api.deleteMcpServer).mockImplementation(async (_url, id) => {
      held = held.filter((one) => one.id !== id);
      return null;
    });
  },
} satisfies Meta<typeof AgentPluginsPage>;

export default meta;
type Story = StoryObj<typeof meta>;

export const MarketplaceSkills: Story = {
  beforeEach: () => {
    marketplaceSkillOn = true;
    mocked(marketplaceApi.listAgentPluginSkills).mockImplementation(async () => ({
      items: [
        {
          installId: 'install-research',
          plugin: 'research',
          skill: 'summarize',
          name: 'research:summarize',
          description: 'Summarize trustworthy sources.',
          enabled: marketplaceSkillOn,
        },
        {
          installId: 'install-research',
          plugin: 'research',
          skill: 'cite',
          name: 'research:cite',
          description: 'Cite the sources used.',
          enabled: true,
        },
      ],
    }));
    mocked(marketplaceApi.setAgentPluginSkill).mockImplementation(
      async (_url, _agent, installId, skill, enabled) => {
        if (skill === 'summarize') marketplaceSkillOn = enabled;
        return {
          installId,
          plugin: 'research',
          skill,
          name: `research:${skill}`,
          description: '',
          enabled,
        };
      },
    );
  },
  play: async ({ args }) => {
    const row = await screen.findByRole('region', { name: 'Plugin skills' });
    await expect(within(row).getByText('research:summarize')).toBeVisible();
    await expect(within(row).getByText('research:cite')).toBeVisible();
    const toggle = within(row).getByRole('switch', { name: 'research:summarize' });
    await expect(toggle).toBeChecked();
    await userEvent.click(toggle);
    await expect(marketplaceApi.setAgentPluginSkill).toHaveBeenCalledWith(
      args.gatewayUrl,
      mira.id,
      'install-research',
      'summarize',
      false,
    );
    await waitFor(() => expect(toggle).not.toBeChecked());
    await expect(within(row).getByRole('switch', { name: 'research:cite' })).toBeChecked();
    await userEvent.click(toggle);
    await waitFor(() => expect(toggle).toBeChecked());
    await expect(marketplaceApi.setAgentPluginSkill).toHaveBeenLastCalledWith(
      args.gatewayUrl,
      mira.id,
      'install-research',
      'summarize',
      true,
    );
  },
};

/**
 * Every agent's and the agent's own, apart; native plugins beside MCP servers; a tool choice and a
 * replacement are said.
 */
export const Lists: Story = {
  play: async ({ args }) => {
    await expect(
      await screen.findByText(/An installed plugin is on for every agent/),
    ).toBeVisible();
    const workspace = await screen.findByRole('region', { name: 'Every agent' });
    await expect(within(workspace).getByText('GitHub')).toBeVisible();
    await expect(within(workspace).getByText('Docs')).toBeVisible();
    await expect(within(workspace).getByText('Only lookup, summarize')).toBeVisible();
    await expect(within(workspace).getByText(/its own Wiki is used instead/)).toBeVisible();
    const own = screen.getByRole('region', { name: 'Mira' });
    await expect(within(own).getByText('Notes')).toBeVisible();
    await expect(within(own).getByRole('button', { name: 'Add one for Mira' })).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Mira' }));
    await expect(args.onBack).toHaveBeenCalledOnce();
  },
};

/** A native plugin is switched off for this agent alone, as a server is. */
export const SwitchesANativePluginOff: Story = {
  play: async ({ args }) => {
    const sign = await screen.findByRole('switch', { name: 'GitHub' });
    await waitFor(() => expect(sign).toBeChecked());
    await userEvent.click(sign);
    await expect(plugins.setAgentPlugin).toHaveBeenLastCalledWith(
      args.gatewayUrl,
      mira.id,
      'account-github',
      false,
    );
    await waitFor(() => expect(screen.getByRole('switch', { name: 'GitHub' })).not.toBeChecked());
  },
};

/** A native plugin's tools are chosen like a server's; it is not edited or deleted here. */
export const NativePluginChoosesTools: Story = {
  play: async ({ args }) => {
    await userEvent.click(await screen.findByRole('button', { name: 'More about GitHub' }));
    await expect((await screen.findAllByRole('menuitem')).map((item) => item.textContent)).toEqual([
      'Choose tools',
    ]);
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    await choose('GitHub', 'Choose tools');
    await expect(
      await within(await screen.findByRole('dialog')).findByText('lookup'),
    ).toBeVisible();
    await expect(plugins.listPluginTools).toHaveBeenCalledWith(
      args.gatewayUrl,
      mira.id,
      'account-github',
    );
  },
};

/** Manage plugins leads to Customize, where they are installed. */
export const LeadsToManage: Story = {
  play: async ({ args }) => {
    await userEvent.click(await screen.findByRole('button', { name: 'Manage plugins' }));
    await expect(args.onManage).toHaveBeenCalledOnce();
  },
};

/** The switch is the agent's own: it says nothing of anyone else's. */
export const SwitchesOnAndOff: Story = {
  play: async ({ args }) => {
    const sign = (name: string) => screen.getByRole('switch', { name });
    await waitFor(() => expect(sign('Docs')).toBeChecked());
    await expect(sign('Tracker')).not.toBeChecked();
    await userEvent.click(sign('Tracker'));
    await expect(plugins.setAgentPlugin).toHaveBeenLastCalledWith(
      args.gatewayUrl,
      mira.id,
      'account-tracker',
      true,
    );
    await waitFor(() => expect(sign('Tracker')).toBeChecked());
    await userEvent.click(sign('Docs'));
    await waitFor(() => expect(sign('Docs')).not.toBeChecked());
    await userEvent.click(sign('Notes'));
    await waitFor(() => expect(sign('Notes')).not.toBeChecked());
  },
};

export const StaysOffWhenNotKept: Story = {
  beforeEach: () => {
    mocked(plugins.setAgentPlugin).mockRejectedValue(new Error('It could not be kept.'));
  },
  play: async () => {
    await userEvent.click(await screen.findByRole('switch', { name: 'Tracker' }));
    await expect(await screen.findByText('It could not be kept.')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('switch', { name: 'Tracker' })).not.toBeChecked());
  },
};

/** The workspace's has one thing to do, choose its tools; the agent's own has all four, but only a server that signs in has Sign in. */
export const Menus: Story = {
  play: async () => {
    const items = async (name: string) => {
      await userEvent.click(await screen.findByRole('button', { name }));
      return (await screen.findAllByRole('menuitem')).map((item) => item.textContent);
    };
    await expect(await items('More about Docs')).toEqual(['Choose tools']);
    await userEvent.keyboard('{Escape}');
    // The first is gone before the second is read: while it closes its items are still there.
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    await expect(await items('More about Notes')).toEqual([
      'Edit',
      'Choose tools',
      'Sign in',
      'Delete',
    ]);
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    // The workspace's Wiki is listed too; its own comes second.
    const wikis = await screen.findAllByRole('button', { name: 'More about Wiki' });
    await userEvent.click(wikis[1]);
    await expect((await screen.findAllByRole('menuitem')).map((item) => item.textContent)).toEqual([
      'Edit',
      'Choose tools',
      'Delete',
    ]);
  },
};

/** With no choice every tool is on; leaving one out keeps the others, and the rest are listed. */
export const ChoosesTools: Story = {
  play: async ({ args }) => {
    await choose('Docs', 'Choose tools');
    const dialog = await screen.findByRole('dialog');
    await expect(await within(dialog).findByText('lookup')).toBeVisible();
    await expect(within(dialog).getByText(/Finds pages that match/)).toBeVisible();
    await expect(within(dialog).getByText('3 of 3 on')).toBeVisible();
    await userEvent.click(within(dialog).getByRole('switch', { name: 'write' }));
    await expect(within(dialog).getByText('2 of 3 on')).toBeVisible();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(plugins.setPluginTools).toHaveBeenCalledWith(
        args.gatewayUrl,
        mira.id,
        'account-docs',
        ['lookup', 'summarize'],
      ),
    );
    await closed();
    // Search had these two already: it is Docs that has them now too.
    const docs = screen.getByRole('button', { name: 'More about Docs' }).closest('.group\\/row');
    await expect(
      await within(docs as HTMLElement).findByText('Only lookup, summarize'),
    ).toBeVisible();
  },
};

/** Where tools were chosen the dialog starts from them, and All tools lifts the limit. */
export const BackToAllTools: Story = {
  play: async ({ args }) => {
    await choose('Search', 'Choose tools');
    const dialog = await screen.findByRole('dialog');
    await waitFor(() =>
      expect(within(dialog).getByRole('switch', { name: 'lookup' })).toBeChecked(),
    );
    await expect(within(dialog).getByRole('switch', { name: 'write' })).not.toBeChecked();
    await expect(within(dialog).getByText('2 of 3 on')).toBeVisible();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Turn all on' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(plugins.setPluginTools).toHaveBeenCalledWith(
        args.gatewayUrl,
        mira.id,
        'account-search',
        null,
      ),
    );
  },
};

/** None at all is the server switch's to say. */
export const NoToolsNeedsTheSwitch: Story = {
  play: async () => {
    await choose('Docs', 'Choose tools');
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(await within(dialog).findByRole('button', { name: 'Turn all off' }));
    await expect(within(dialog).getByText(/switch the server off/)).toBeVisible();
    await expect(within(dialog).getByRole('button', { name: 'Save' })).toBeDisabled();
  },
};

/** A server with many tools: search narrows the list, and all / none apply to what is shown. */
export const ManyTools: Story = {
  beforeEach: () => {
    mocked(plugins.listPluginTools).mockResolvedValue({ items: manyTools(120) });
  },
  play: async ({ args }) => {
    await choose('Docs', 'Choose tools');
    const dialog = await screen.findByRole('dialog');
    await expect(await within(dialog).findByText('120 of 120 on')).toBeVisible();
    // The list scrolls in a box of its own, so the buttons stay in reach.
    const list = within(dialog).getByRole('list', { name: 'Tools' });
    await expect(list.scrollHeight).toBeGreaterThan(list.clientHeight);
    const search = within(dialog).getByRole('searchbox', { name: 'Search tools' });
    await waitFor(() => expect(search).toHaveFocus());
    // The description is searched too: every fifth tool finds records.
    await userEvent.type(search, 'finds');
    await expect(await within(dialog).findByText(/120 of 120 on . 24 shown/)).toBeVisible();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Turn shown off' }));
    await expect(within(dialog).getByText(/96 of 120 on . 24 shown/)).toBeVisible();
    await userEvent.clear(search);
    await expect(within(dialog).getByText('96 of 120 on')).toBeVisible();
    await expect(within(dialog).getByRole('switch', { name: 'tool_001' })).not.toBeChecked();
    await expect(within(dialog).getByRole('switch', { name: 'tool_002' })).toBeChecked();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(plugins.setPluginTools).toHaveBeenCalledWith(
        args.gatewayUrl,
        mira.id,
        'account-docs',
        expect.arrayContaining(['tool_002']),
      ),
    );
    const sent = mocked(plugins.setPluginTools).mock.calls.at(-1)?.[3] ?? [];
    await expect(sent).toHaveLength(96);
    await expect(sent).not.toContain('tool_001');
  },
};

/** A search with no match says so, and offers nothing to turn on. */
export const NoToolMatches: Story = {
  play: async () => {
    await choose('Docs', 'Choose tools');
    const dialog = await screen.findByRole('dialog');
    await userEvent.type(
      await within(dialog).findByRole('searchbox', { name: 'Search tools' }),
      'zzz',
    );
    await expect(within(dialog).getByText('No tool matches "zzz".')).toBeVisible();
    await expect(within(dialog).getByRole('button', { name: 'Turn shown on' })).toBeDisabled();
  },
};

/** An MCP server's row has the server mark the Plugins page gives it; a native plugin its own. */
export const RowsHaveTheirMarks: Story = {
  play: async () => {
    const row = async (name: string) =>
      (await screen.findByText(name)).closest('.group\\/row') as HTMLElement;
    await expect((await row('Docs')).querySelector('svg.lucide-server')).not.toBeNull();
    await expect((await row('GitHub')).querySelector('svg.lucide-server')).toBeNull();
  },
};

/** A server that does not answer cannot be asked what it offers. */
export const ToolsNotRead: Story = {
  beforeEach: () => {
    mocked(plugins.listPluginTools).mockRejectedValue(new Error('The server did not answer.'));
  },
  play: async () => {
    await choose('Docs', 'Choose tools');
    const dialog = await screen.findByRole('dialog');
    await expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'The server did not answer.',
    );
    await expect(within(dialog).queryByRole('button', { name: 'Save' })).toBeNull();
  },
};

export const RemovesOwn: Story = {
  play: async ({ args }) => {
    await choose('Notes', 'Delete');
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }),
    );
    await waitFor(() =>
      expect(api.deleteMcpServer).toHaveBeenCalledWith(args.gatewayUrl, 'account-notes-mira'),
    );
    await waitFor(() => expect(screen.queryByText('Notes')).toBeNull());
  },
};

export const Empty: Story = {
  beforeEach: () => {
    held = [];
  },
};

/** Added here it is for this agent alone. */
export const AddsOneForTheAgent: Story = {
  play: async ({ args }) => {
    await userEvent.click(await screen.findByRole('button', { name: 'Add one for Mira' }));
    const dialog = await screen.findByRole('dialog');
    await waitFor(() => expect(within(dialog).getByText(/Only Mira gets it/)).toBeVisible());
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Name' }), 'Docs');
    await userEvent.type(
      within(dialog).getByRole('textbox', { name: 'Address' }),
      'https://mcp.example.com/mcp',
    );
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add' }));
    await waitFor(() =>
      expect(api.createMcpServer).toHaveBeenCalledWith(
        args.gatewayUrl,
        expect.objectContaining({ scope: { type: 'agents', agents: [mira.id] } }),
      ),
    );
  },
};
