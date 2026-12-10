import type { Meta, StoryObj } from '@storybook/react-vite';
import { Globe, X } from 'lucide-react';
import { useState } from 'react';
import { expect, fireEvent, screen, userEvent, waitFor } from 'storybook/test';
import { shareOut } from '../../lib/window/shell-layout';
import { useShellStore } from '../../stores/shellStore';
import { Button } from '../ui/Button';
import { ToolbarButton } from '../ui/ToolbarButton';
import { Shell } from './Shell';
import { useShell } from './shellContext';
import { Inspector, Rail, Sidebar, ToolbarItem } from './slots';

function Page() {
  const [inspected, setInspected] = useState(true);
  const { inspector } = useShell();
  return (
    <>
      <ToolbarItem placement="principal">Page title</ToolbarItem>
      <ToolbarItem>
        <ToolbarButton icon={Globe} label="Open inspector" onClick={inspector.toggle} />
      </ToolbarItem>
      <div className="grid flex-1 place-items-center">
        <Button onClick={() => setInspected((shown) => !shown)}>Toggle having an inspector</Button>
      </div>
      {inspected ? (
        <Inspector>
          <ToolbarItem placement="start">Inspector title</ToolbarItem>
          <ToolbarItem>
            <ToolbarButton icon={X} label="Close inspector" onClick={inspector.toggle} />
          </ToolbarItem>
          <p className="p-4">Inspector body</p>
        </Inspector>
      ) : null}
    </>
  );
}

const meta = {
  title: 'Components/Shell',
  component: Shell,
  parameters: { layout: 'fullscreen' },
  beforeEach: () => {
    useShellStore.setState({
      sidebarOpen: true,
      inspectorOpen: true,
      sidebarWidth: null,
      inspectorWidth: null,
    });
  },
  args: {
    children: (
      <>
        <Sidebar>
          <ToolbarItem>Sidebar action</ToolbarItem>
          <p className="p-4">Sidebar body</p>
        </Sidebar>
        <Page />
      </>
    ),
  },
  render: (args) => (
    <div className="h-dvh bg-canvas text-ink">
      <Shell {...args} />
    </div>
  ),
} satisfies Meta<typeof Shell>;

export default meta;

type Story = StoryObj<typeof meta>;

export const CollapseAndResize: Story = {
  play: async () => {
    await userEvent.click(screen.getByRole('button', { name: 'Hide sidebar' }));
    await waitFor(() => expect(screen.queryByText('Sidebar body')).not.toBeVisible());
    fireEvent.keyDown(document, { key: 'b', metaKey: true, ctrlKey: true });
    await waitFor(() => expect(screen.getByText('Sidebar body')).toBeVisible());
    const edge = screen.getByRole('separator', { name: 'Resize sidebar' });
    // Unless it is prevented, a drag selects the text it passes over.
    await expect(fireEvent.mouseDown(edge)).toBe(false);
    edge.focus();
    await userEvent.keyboard('{ArrowRight}');
    await expect(useShellStore.getState().sidebarWidth).toBe(288);
    fireEvent.doubleClick(edge);
    await expect(useShellStore.getState().sidebarWidth).toBeNull();
    fireEvent.keyDown(document, { key: 'b', metaKey: true, ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(screen.queryByText('Inspector body')).not.toBeVisible());
    fireEvent.keyDown(document, { key: 'b', metaKey: true, ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(screen.getByText('Inspector body')).toBeVisible());
  },
};

/** A view that declares no inspector has none, and whether it was open is kept for the next. */
export const InspectorComesFromTheView: Story = {
  play: async () => {
    const toggle = screen.getByRole('button', { name: 'Toggle having an inspector' });
    await userEvent.click(toggle);
    await waitFor(() => expect(screen.queryByText('Inspector body')).not.toBeInTheDocument());
    await userEvent.click(toggle);
    await waitFor(() => expect(screen.getByText('Inspector body')).toBeVisible());
    const inspector = screen.getByRole('complementary', { name: 'Inspector' });
    await expect(inspector).not.toHaveAttribute('inert');
  },
};

export const InspectorActionsAlign: Story = {
  play: async () => {
    const close = await screen.findByRole('button', { name: 'Close inspector' });
    await waitFor(() => {
      const inspector = screen.getByRole('complementary', { name: 'Inspector' });
      expect(
        inspector.getBoundingClientRect().right - close.getBoundingClientRect().right,
      ).toBeCloseTo(8, 1);
    });
    const right = close.getBoundingClientRect().right;
    await userEvent.click(close);
    await waitFor(() => expect(screen.queryByText('Inspector body')).not.toBeVisible());
    const open = await screen.findByRole('button', { name: 'Open inspector' });
    await waitFor(() => expect(open.getBoundingClientRect().right).toBeCloseTo(right, 1));
  },
};

const withRail = (
  <>
    <Rail>
      <button type="button" aria-label="Agents" aria-current="page">
        A
      </button>
      <div className="mt-auto">
        <button type="button" aria-label="Settings">
          S
        </button>
      </div>
    </Rail>
    <Sidebar>
      <p className="p-4">Sidebar body</p>
    </Sidebar>
    <Page />
  </>
);

/** The rail stays at the window's edge, with the sidebar shown or away. */
export const WithRail: Story = {
  args: { children: withRail },
  play: async () => {
    const rail = screen.getByRole('navigation', { name: 'Places' });
    await expect(rail.getBoundingClientRect().width).toBe(52);
    const sidebar = screen.getByRole('complementary', { name: 'Sidebar' });
    await expect(sidebar.getBoundingClientRect().left).toBe(52);
    await userEvent.click(screen.getByRole('button', { name: 'Hide sidebar' }));
    await waitFor(() => expect(screen.queryByText('Sidebar body')).not.toBeVisible());
    await expect(rail).toBeVisible();
    await expect(screen.getByRole('button', { name: 'Settings' })).toBeVisible();
  },
};

export const Compact: Story = {
  args: { children: withRail },
  render: (args) => (
    <div className="h-dvh w-full max-w-[36rem] bg-canvas text-ink">
      <Shell {...args} />
    </div>
  ),
  play: async () => {
    await userEvent.click(screen.getByRole('button', { name: 'Show sidebar' }));
    await waitFor(() => expect(screen.getByText('Sidebar body')).toBeVisible());
    await expect(screen.getByRole('button', { name: 'Close sidebar' })).toBeVisible();
    await expect(screen.queryByRole('separator', { name: 'Resize sidebar' })).toBeNull();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByText('Sidebar body')).not.toBeVisible());
    await expect(useShellStore.getState().sidebarOpen).toBe(true);
  },
};

/** How windows of several widths are shared out. */
export const Sharing: Story = {
  play: async () => {
    const open = { shown: true, chosen: null };
    const wide = shareOut(1400, open, open);
    await expect([wide.sidebar, wide.inspector, wide.full]).toEqual([256, 572, false]);
    // The content keeps its minimum, whatever was chosen.
    const greedy = shareOut(1100, { shown: true, chosen: 420 }, { shown: true, chosen: 900 });
    await expect(1100 - greedy.sidebar - greedy.inspector).toBe(400);
    await expect(greedy.full).toBe(false);
    // No room beside it: the inspector takes the content's place, and the sidebar stays.
    const narrow = shareOut(760, open, open);
    await expect([narrow.full, narrow.sidebar + narrow.inspector]).toEqual([true, 760]);
    const phone = shareOut(390, open, open);
    await expect([phone.compact, phone.full, phone.inspector]).toEqual([true, true, 390]);
  },
};
