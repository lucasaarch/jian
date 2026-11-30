import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, fireEvent, screen, userEvent, waitFor, within } from 'storybook/test';
import { useShellStore } from '../../stores/shellStore';
import { mockTauri, mockWeb } from '../../storybook/tauri';
import { Button } from '../Button';
import { Shell } from './Shell';
import { shareOut } from './shellLayout';
import { Inspector, Sidebar, ToolbarItem } from './slots';

function Page() {
  const [inspected, setInspected] = useState(true);
  return (
    <>
      <ToolbarItem placement="principal">Page title</ToolbarItem>
      <ToolbarItem>Page action</ToolbarItem>
      <div className="grid flex-1 place-items-center">
        <Button onClick={() => setInspected((shown) => !shown)}>Toggle having an inspector</Button>
      </div>
      {inspected ? (
        <Inspector>
          <ToolbarItem placement="start">Inspector title</ToolbarItem>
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
    mockWeb();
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

const toolbar = (name: string) =>
  within(document.querySelector(`[data-toolbar=${name}]`) as HTMLElement);

/** Each item is in the toolbar of the column it was declared in, however deep. */
export const ToolbarsBelongToTheirColumns: Story = {
  play: async () => {
    await expect(toolbar('sidebar').getByText('Sidebar action')).toBeInTheDocument();
    await expect(toolbar('content').getByText('Page title')).toBeInTheDocument();
    await expect(toolbar('content').getByText('Page action')).toBeInTheDocument();
    await expect(toolbar('inspector').getByText('Inspector title')).toBeInTheDocument();
  },
};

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
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByText('Inspector body')).not.toBeVisible());
    await userEvent.click(screen.getByRole('button', { name: 'Show inspector' }));
    await waitFor(() => expect(screen.getByText('Inspector body')).toBeVisible());
  },
};

/** A view that declares no inspector has no button for one, and its choice is kept for the next. */
export const InspectorComesFromTheView: Story = {
  play: async () => {
    const toggle = screen.getByRole('button', { name: 'Toggle having an inspector' });
    await userEvent.click(toggle);
    await waitFor(() => expect(screen.queryByRole('button', { name: /inspector$/ })).toBe(toggle));
    await userEvent.click(toggle);
    await expect(await screen.findByRole('button', { name: 'Hide inspector' })).toBeVisible();
  },
};

export const MacOS: Story = { beforeEach: () => void mockTauri('macos') };
export const Windows: Story = { beforeEach: () => void mockTauri('windows') };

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
