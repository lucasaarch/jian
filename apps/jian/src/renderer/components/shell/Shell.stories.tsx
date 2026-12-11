import type { Meta, StoryObj } from '@storybook/react-vite';
import { Globe, X } from 'lucide-react';
import { AnimatePresence, useIsPresent } from 'motion/react';
import { useState } from 'react';
import { expect, fireEvent, screen, userEvent, waitFor } from 'storybook/test';
import { shareOut } from '../../lib/window/shell-layout';
import { useShellStore } from '../../stores/shellStore';
import { AgentPage } from '../chat/AgentPage';
import { Button } from '../ui/Button';
import { ToolbarButton } from '../ui/ToolbarButton';
import { WorkspaceScene } from '../workspace/WorkspaceScene';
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

let finishArrivalModels: (() => void) | undefined;

export const AgentArrivalFocus: Story = {
  args: {
    entering: true,
    children: (
      <>
        <Rail>Places</Rail>
        <Sidebar>Agents</Sidebar>
        <AgentPage
          agent={{ id: 'new-agent', name: 'Nova', avatar: null, role: 'developer' }}
          gatewayId="arrival"
          conversationId={null}
          composerFocus={1}
          onOpenConversation={() => {}}
        />
      </>
    ),
  },
  beforeEach: () => {
    const fetchOriginal = window.fetch;
    window.fetch = (input, options) => {
      const request = input instanceof Request ? input : new Request(input, options);
      if (new URL(request.url).pathname === '/gateways/arrival/v1/providers') {
        return new Promise((resolve) => {
          finishArrivalModels = () => resolve(Response.json([]));
        });
      }
      return fetchOriginal(input, options);
    };
    return () => {
      finishArrivalModels?.();
      finishArrivalModels = undefined;
      window.fetch = fetchOriginal;
    };
  },
  play: async () => {
    const introduction = screen.getByRole('region', { name: 'Agent introduction' });
    await expect(screen.getByRole('heading', { name: 'Nova' })).toBeInTheDocument();
    const composer = screen.getByLabelText('Message Nova');
    await expect(composer).toHaveFocus();
    const loading = await screen.findByRole('status', { name: 'Loading models' });
    await expect(loading).toHaveTextContent(/^$/);
    await waitFor(
      () => {
        const width = screen
          .getByRole('navigation', { name: 'Places' })
          .getBoundingClientRect().width;
        expect(width).toBeGreaterThan(0);
        expect(width).toBeLessThan(50);
        const opacity = Number(getComputedStyle(introduction).opacity);
        expect(opacity).toBeGreaterThan(0);
        expect(opacity).toBeLessThan(1);
      },
      { interval: 16, timeout: 600 },
    );
    await waitFor(() => expect(introduction).toHaveStyle({ opacity: '1' }));
    await waitFor(() =>
      expect(screen.getByRole('region', { name: 'Conversation composer' })).toHaveStyle({
        opacity: '1',
      }),
    );
    const rail = screen.getByRole('navigation', { name: 'Places' });
    await waitFor(() => expect(rail.getBoundingClientRect().width).toBe(52));
    finishArrivalModels?.();
    const model = await screen.findByRole('combobox', { name: 'Model: Choose a model' });
    await waitFor(() => expect(loading).not.toBeInTheDocument());
    await expect(model).toBeVisible();
  },
};

/** The rail and sidebar free their space together. */
export const WithRail: Story = {
  args: { children: withRail },
  play: async () => {
    const rail = screen.getByRole('navigation', { name: 'Places' });
    await expect(rail.getBoundingClientRect().width).toBe(52);
    const sidebar = screen.getByRole('complementary', { name: 'Sidebar' });
    await expect(sidebar.getBoundingClientRect().left).toBe(52);
    await userEvent.click(screen.getByRole('button', { name: 'Hide sidebar' }));
    await waitFor(() => expect(screen.queryByText('Sidebar body')).not.toBeVisible());
    await waitFor(() => expect(rail.getBoundingClientRect().width).toBe(0));
    await userEvent.click(screen.getByRole('button', { name: 'Show sidebar' }));
    await expect(screen.getByRole('button', { name: 'Settings' })).toBeVisible();
  },
};

function ExitingShell() {
  const present = useIsPresent();
  return <Shell closing={!present}>{withRail}</Shell>;
}

export const NavigationExit: Story = {
  render: function Example() {
    const [open, setOpen] = useState(true);
    return (
      <div className="relative h-dvh bg-canvas text-ink">
        <Button className="absolute right-5 bottom-5 z-10" onClick={() => setOpen(false)}>
          Open creation
        </Button>
        <AnimatePresence initial={false}>
          {open ? (
            <WorkspaceScene key="shell" bare>
              <ExitingShell />
            </WorkspaceScene>
          ) : null}
        </AnimatePresence>
      </div>
    );
  },
  play: async () => {
    const rail = screen.getByRole('navigation', { name: 'Places' });
    await userEvent.click(screen.getByRole('button', { name: 'Open creation' }));
    await expect(rail).toBeInTheDocument();
    await waitFor(() => {
      expect(rail).toBeInTheDocument();
      expect(rail.getBoundingClientRect().width).toBeLessThan(4);
    });
    await waitFor(() => expect(rail).not.toBeInTheDocument());
    await expect(useShellStore.getState().sidebarOpen).toBe(true);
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
