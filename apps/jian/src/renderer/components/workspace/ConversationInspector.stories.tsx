import type { Meta, StoryObj } from '@storybook/react-vite';
import { FileText, X } from 'lucide-react';
import { useState } from 'react';
import { expect, screen, userEvent, waitFor, within } from 'storybook/test';
import { useOpenConversationLink } from '../../hooks/chat/useOpenConversationLink';
import { useShellStore } from '../../stores/shellStore';
import { Markdown } from '../chat/Markdown';
import { Shell } from '../shell/Shell';
import { Inspector, Sidebar, ToolbarItem } from '../shell/slots';
import { ToolbarButton } from '../ui/ToolbarButton';
import { browserActions, cookieImports, installBrowserFixture } from './browserFixture';
import { ConversationInspector } from './ConversationInspector';

function ChatLinkExample() {
  const openLink = useOpenConversationLink({
    gatewayId: 'local',
    agentId: 'fixture',
    conversationId: 'chat',
  });
  return (
    <div className="p-4">
      <Markdown
        text={
          '[Open existing browser page](https://example.com/) [Open a new page](https://other.example/)'
        }
        onOpenLink={openLink}
      />
    </div>
  );
}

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
        <ChatLinkExample />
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

function NewChatInspectorExample() {
  return (
    <div className="h-dvh">
      <Shell>
        <Sidebar>
          <p>Agents</p>
        </Sidebar>
        <ConversationInspector
          gatewayId="local"
          agentId="fixture"
          conversationId={null}
          adoptDraft
        />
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
    browserActions.length = 0;
    cookieImports.length = 0;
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

    await userEvent.click(screen.getByRole('link', { name: 'Open existing browser page' }));
    await expect(browserActions).toEqual([{ type: 'select', tabId: 'saved-tab' }]);
    browserActions.length = 0;
    await userEvent.click(screen.getByRole('link', { name: 'Open a new page' }));
    await expect(browserActions).toEqual([
      { type: 'new-tab' },
      { type: 'navigate', address: 'https://other.example/' },
    ]);
    browserActions.length = 0;

    await userEvent.click(panel.getByRole('button', { name: 'Browser options' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Import cookies…' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Chrome' }));
    await waitFor(() =>
      expect(
        screen.getByText(/The agent can access sites using your signed-in sessions/),
      ).toBeVisible(),
    );
    await userEvent.click(screen.getByRole('button', { name: 'All sites' }));
    await expect(cookieImports).toEqual([
      { scope: '["local","fixture","chat"]', source: 'chrome' },
    ]);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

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

/** New chats keep the artifacts action available in the toolbar. */
export const NewChatArtifacts: Story = {
  args: { gatewayId: 'local', agentId: 'fixture', conversationId: null, adoptDraft: true },
  render: () => <NewChatInspectorExample />,
  play: async () => {
    const artifacts = screen.getByRole('button', { name: 'Show artifacts' });
    await expect(artifacts).toBeEnabled();
    await userEvent.click(artifacts);
    await waitFor(() => expect(screen.getByText('Start a conversation first')).toBeVisible());
  },
};
