import type { Meta, StoryObj } from '@storybook/react-vite';
import { FileText, X } from 'lucide-react';
import { useState } from 'react';
import { expect, screen, userEvent, within } from 'storybook/test';
import { useShellStore } from '../../stores/shellStore';
import { Shell } from '../shell/Shell';
import { Inspector, Sidebar, ToolbarItem } from '../shell/slots';
import { ToolbarButton } from '../ui/ToolbarButton';
import { installBrowserFixture } from './browserFixture';
import { ConversationInspector } from './ConversationInspector';

function InspectorToolbarExample() {
  const [details, setDetails] = useState(false);
  return (
    <div className="h-dvh">
      <Shell>
        <Sidebar>
          <p>Agents</p>
        </Sidebar>
        <ToolbarItem>
          <ToolbarButton icon={FileText} label="Open details" onClick={() => setDetails(true)} />
        </ToolbarItem>
        <ConversationInspector
          gatewayId="local"
          agentId="fixture"
          conversationId="chat"
          adoptDraft={false}
        />
        {details ? (
          <Inspector onClose={() => setDetails(false)}>
            <ToolbarItem placement="start">Details</ToolbarItem>
            <ToolbarItem>
              <ToolbarButton icon={X} label="Close details" onClick={() => setDetails(false)} />
            </ToolbarItem>
            <p>Details content</p>
          </Inspector>
        ) : null}
      </Shell>
    </div>
  );
}

const meta = {
  title: 'Workspace/Conversation Inspector',
  component: ConversationInspector,
  parameters: { layout: 'fullscreen' },
  render: () => <InspectorToolbarExample />,
  beforeEach: () => {
    useShellStore.getState().set({ sidebarOpen: true, inspectorOpen: false, inspectorWidth: null });
    return installBrowserFixture();
  },
} satisfies Meta<typeof ConversationInspector>;

export default meta;
type Story = StoryObj<typeof meta>;

export const ToolbarItemReplacesBrowser: Story = {
  args: { gatewayId: 'local', agentId: 'fixture', conversationId: 'chat', adoptDraft: false },
  play: async () => {
    await userEvent.click(screen.getByRole('button', { name: 'Show browser' }));
    const inspector = await screen.findByRole('complementary', { name: 'Inspector' });
    const panel = within(inspector);
    const address = await panel.findByRole('textbox', { name: 'Address or search' });
    await expect(address).toBeVisible();
    await expect(panel.queryByRole('region', { name: 'Favorites' })).not.toBeInTheDocument();
    await expect(panel.queryByRole('region', { name: 'Recent sites' })).not.toBeInTheDocument();
    const tabs = panel.getByRole('group', { name: 'Browser tabs' });
    await expect(within(tabs).getByRole('button', { name: 'New tab' })).toHaveAttribute(
      'aria-current',
      'true',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Open details' }));
    await expect(await panel.findByText('Details content')).toBeVisible();
    await expect(
      panel.queryByRole('textbox', { name: 'Address or search' }),
    ).not.toBeInTheDocument();
    await expect(panel.queryByRole('button', { name: 'Close browser' })).not.toBeInTheDocument();
    await userEvent.click(panel.getByRole('button', { name: 'Close details' }));
    await expect(await panel.findByRole('textbox', { name: 'Address or search' })).toBeVisible();

    await userEvent.click(screen.getByRole('button', { name: 'Open details' }));
    await userEvent.click(screen.getByRole('button', { name: 'Show browser' }));
    await expect(await panel.findByRole('textbox', { name: 'Address or search' })).toBeVisible();
    await expect(panel.queryByText('Details content')).not.toBeInTheDocument();
  },
};
