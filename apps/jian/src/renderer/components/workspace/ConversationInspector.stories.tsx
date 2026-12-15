import type { Meta, StoryObj } from '@storybook/react-vite';
import { FileText, X } from 'lucide-react';
import { useState } from 'react';
import { expect, screen, userEvent, within } from 'storybook/test';
import { browserScopeKey, type InspectorBrowserBridge } from '../../../shared/browser';
import { useShellStore } from '../../stores/shellStore';
import { Shell } from '../shell/Shell';
import { Inspector, Sidebar, ToolbarItem } from '../shell/slots';
import { ToolbarButton } from '../ui/ToolbarButton';
import { ConversationInspector } from './ConversationInspector';

const browser: InspectorBrowserBridge = {
  control: async () => ({ result: 'Ready' }),
  cancelControl: () => {},
  show: async (scope) => ({
    key: browserScopeKey(scope),
    tabs: [
      { id: 'saved-tab', url: 'https://example.com/', title: 'Example' },
      { id: 'blank-tab', url: '', title: '' },
    ],
    activeId: 'blank-tab',
    loading: false,
    canBack: false,
    canForward: false,
    favorite: false,
    favorites: [],
    recents: [],
  }),
  action: async () => {},
  layout: () => {},
  snapshot: async () => null,
  onChanged: () => () => {},
  onShortcut: () => () => {},
};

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
    const original = Object.getOwnPropertyDescriptor(window, 'jian');
    Object.defineProperty(window, 'jian', { value: { browser }, configurable: true });
    useShellStore.getState().set({ sidebarOpen: true, inspectorOpen: false, inspectorWidth: null });
    return () => {
      if (original) Object.defineProperty(window, 'jian', original);
      else Reflect.deleteProperty(window, 'jian');
    };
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
    await expect(panel.queryByText('Conversations')).not.toBeInTheDocument();
    await expect(panel.getByRole('heading', { name: 'Start browsing' })).toBeVisible();
    await expect(panel.queryByRole('region', { name: 'Favorites' })).not.toBeInTheDocument();
    await expect(panel.queryByRole('region', { name: 'Recent sites' })).not.toBeInTheDocument();
    const tabs = panel.getByRole('group', { name: 'Browser tabs' });
    await expect(within(tabs).getByRole('button', { name: 'New tab' })).toHaveAttribute(
      'aria-current',
      'true',
    );
    await expect(tabs.closest('[data-toolbar="inspector"]')).not.toBeNull();
    const first = within(tabs).getByRole('button', { name: 'Example' }).getBoundingClientRect();
    const next = within(tabs).getByRole('button', { name: 'New tab' }).getBoundingClientRect();
    await expect(next.top).toBeCloseTo(first.top);
    await expect(next.left).toBeGreaterThan(first.right);
    const field = address.getBoundingClientRect();
    const close = panel.getByRole('button', { name: 'Close browser' });
    const closeBounds = close.getBoundingClientRect();
    const header = close.closest('header');
    if (!header) throw new Error('The browser close button has no toolbar.');
    const toolbarGap = Number.parseFloat(getComputedStyle(header).columnGap);
    await expect(field.height).toBeCloseTo(closeBounds.height);
    const radius = getComputedStyle(address).borderRadius;
    let previous: DOMRect | undefined;
    for (const name of [
      'Back',
      'Forward',
      'Reload page',
      'Address or search',
      'Add to favorites',
      'Browser options',
    ]) {
      const control = name === 'Address or search' ? address : panel.getByRole('button', { name });
      const bounds = control.getBoundingClientRect();
      if (control !== address) {
        await expect(bounds.width).toBeCloseTo(closeBounds.width);
        await expect(getComputedStyle(control).borderRadius).toBe(radius);
        await expect(getComputedStyle(control).borderTopColor).toBe('rgba(0, 0, 0, 0)');
      }
      await expect(bounds.height).toBeCloseTo(closeBounds.height);
      await expect(bounds.top).toBeCloseTo(field.top);
      if (previous) await expect(bounds.left - previous.right).toBeCloseTo(toolbarGap);
      previous = bounds;
    }
    const menu = panel.getByRole('button', { name: 'Browser options' });
    await expect(menu.getBoundingClientRect().right).toBeCloseTo(closeBounds.right);
    const sidebar = screen.getByRole('complementary', { name: 'Sidebar', hidden: true });
    const inspectorSurface = inspector.firstElementChild;
    const sidebarSurface = sidebar.firstElementChild;
    if (!inspectorSurface || !sidebarSurface) throw new Error('The shell panels did not render.');
    await expect(getComputedStyle(inspectorSurface).backgroundColor).toBe(
      getComputedStyle(sidebarSurface).backgroundColor,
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
