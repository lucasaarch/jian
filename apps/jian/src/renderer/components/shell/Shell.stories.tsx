import type { LlmStreamEvent } from '@jian/protocol';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { Globe, House, Phone, Plus, Search, X } from 'lucide-react';
import { AnimatePresence, useIsPresent } from 'motion/react';
import { useState } from 'react';
import { expect, fireEvent, screen, userEvent, waitFor, within } from 'storybook/test';
import { useWorkspaceShell } from '../../hooks/workspace/useWorkspaceShell';
import { shareOut } from '../../lib/window/shell-layout';
import { useGatewaysStore } from '../../stores/gatewaysStore';
import { useShellStore } from '../../stores/shellStore';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { AgentPage } from '../chat/AgentPage';
import { Button } from '../ui/Button';
import { ToolbarButton } from '../ui/ToolbarButton';
import { WorkspaceScene } from '../workspace/WorkspaceScene';
import { WorkspaceSidebar } from '../workspace/WorkspaceSidebar';
import { HistoryButtons } from './HistoryButtons';
import { RailButton } from './RailButton';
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
        <ToolbarButton icon={Phone} label="Start call" />
        <ToolbarButton icon={Globe} label="Open inspector" onClick={inspector.toggle} />
      </ToolbarItem>
      <div className="grid flex-1 place-items-center">
        <Button onClick={() => setInspected((shown) => !shown)}>Toggle having an inspector</Button>
      </div>
      {inspected ? (
        <Inspector>
          <ToolbarItem placement="start">Inspector title</ToolbarItem>
          <ToolbarItem>
            <ToolbarButton icon={Plus} label="New conversation" />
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

function WorkspaceMemoryExample() {
  const { navigation, agentList, conversationId } = useWorkspaceShell(true);
  return (
    <div className="h-dvh bg-canvas text-ink">
      <Shell>
        <WorkspaceSidebar
          navigation={navigation}
          agentList={{ ...agentList, onCreate: () => {} }}
        />
        <output aria-label="Open conversation">{conversationId ?? 'New chat'}</output>
      </Shell>
    </div>
  );
}

export const WorkspaceMemory: Story = {
  render: () => <WorkspaceMemoryExample />,
  beforeEach: async () => {
    const store = useWorkspaceStore.getState();
    const gateways = useGatewaysStore.getState().gateways;
    const fetch = window.fetch;
    const gatewayId = 'workspace-memory';
    const agentId = 'mira-agent';
    const path = `/gateways/${gatewayId}/v1`;
    window.fetch = (input, options) => {
      const request = input instanceof Request ? input : new Request(input, options);
      const { pathname } = new URL(request.url);
      if (pathname === `${path}/agents`)
        return Promise.resolve(
          Response.json([
            { id: 'ari-agent', name: 'Ari', archived: false },
            { id: agentId, name: 'Mira', archived: false },
          ]),
        );
      if (pathname === `${path}/llm/agents/${agentId}/conversations`)
        return Promise.resolve(
          Response.json([
            { id: 'saved-thread', title: 'Weekly notes', createdAt: new Date().toISOString() },
            { id: 'recent-thread', title: 'Release notes', createdAt: new Date().toISOString() },
          ]),
        );
      return fetch(input, options);
    };
    useGatewaysStore
      .getState()
      .setConnections([{ id: gatewayId, kind: 'local', name: 'This device' }]);
    const priorStorage = localStorage.getItem('jian-workspace');
    localStorage.setItem(
      'jian-workspace',
      JSON.stringify({
        version: 0,
        state: {
          lastAgent: { gatewayId, agentId },
          preferences: {
            [gatewayId]: { [agentId]: { expanded: true, lastConversationId: 'saved-thread' } },
          },
        },
      }),
    );
    await useWorkspaceStore.persist.rehydrate();
    return () => {
      window.fetch = fetch;
      useWorkspaceStore.setState({
        selection: store.selection,
        lastAgent: store.lastAgent,
        preferences: store.preferences,
      });
      if (priorStorage === null) localStorage.removeItem('jian-workspace');
      else localStorage.setItem('jian-workspace', priorStorage);
      useGatewaysStore.setState({ gateways });
    };
  },
  play: async () => {
    const place = screen.getByLabelText('Open conversation');
    const thread = () => screen.getByRole('button', { name: /^Idle Release notes/ });
    const disclosure = () => screen.getByRole('button', { name: 'Threads for Mira' });
    const rail = within(screen.getByRole('navigation', { name: 'Places' }));
    await waitFor(() => expect(place).toHaveTextContent('saved-thread'));
    await expect(disclosure()).toHaveAttribute('aria-expanded', 'true');
    await waitFor(() => expect(thread()).toBeVisible());
    await userEvent.click(thread());
    await waitFor(() => expect(place).toHaveTextContent('recent-thread'));

    fireEvent.click(screen.getByLabelText('New chat with Mira'));
    await waitFor(() => expect(place).toHaveTextContent('New chat'));
    const settings = rail.getByRole('button', { name: 'Settings' });
    await userEvent.click(settings);
    await waitFor(() => expect(settings).toHaveAttribute('aria-current', 'page'));
    await expect(await screen.findByRole('navigation', { name: 'Settings' })).toBeInTheDocument();
    await userEvent.click(rail.getByRole('button', { name: 'Agents' }));
    await waitFor(() => expect(place).toHaveTextContent('recent-thread'));
    await waitFor(() => expect(disclosure()).toHaveAttribute('aria-expanded', 'true'));
    await waitFor(() => expect(thread()).toHaveAttribute('aria-current', 'page'));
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

export const ToolbarSpacing: Story = {
  args: {
    sidebarAction: <ToolbarButton icon={Search} label="Search" />,
    children: (
      <>
        <ToolbarItem placement="navigation">
          <HistoryButtons
            navigation={{ canBack: true, canForward: true, back: () => {}, forward: () => {} }}
          />
        </ToolbarItem>
        {meta.args.children}
      </>
    ),
  },
  play: async () => {
    const gap = (left: string, right: string) =>
      screen.getByRole('button', { name: right }).getBoundingClientRect().left -
      screen.getByRole('button', { name: left }).getBoundingClientRect().right;
    await waitFor(() => {
      expect(gap('Search', 'Hide sidebar')).toBeCloseTo(8, 1);
      expect(gap('Start call', 'Open inspector')).toBeCloseTo(8, 1);
      expect(gap('New conversation', 'Close inspector')).toBeCloseTo(8, 1);
      expect(gap('Back', 'Forward')).toBeCloseTo(8, 1);
    });
    await userEvent.click(screen.getByRole('button', { name: 'Hide sidebar' }));
    await waitFor(() => expect(gap('Forward', 'Search')).toBeCloseTo(8, 1));
  },
};

const withRail = (
  <>
    <Rail>
      <RailButton icon={House} label="Agents" current onClick={() => {}} />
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
    await expect(within(introduction).getByRole('img', { name: 'Nova' })).toBeInTheDocument();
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

let answerComposerSend: ((response: Response) => void) | undefined;

export const ComposerClearsOnSend: Story = {
  args: {
    contentVeil: false,
    children: (
      <AgentPage
        agent={{ id: 'draft-agent', name: 'Nova', avatar: null, role: 'developer' }}
        gatewayId="draft-send"
        conversationId={null}
        composerFocus={1}
        onOpenConversation={() => {}}
      />
    ),
  },
  beforeEach: () => {
    const fetchOriginal = window.fetch;
    window.fetch = (input, options) => {
      const request = input instanceof Request ? input : new Request(input, options);
      const { pathname } = new URL(request.url);
      if (pathname === '/gateways/draft-send/v1/providers') {
        return Promise.resolve(
          Response.json([
            { id: 'fixture-account', active: true, label: 'Example', provider: 'openai' },
          ]),
        );
      }
      if (pathname === '/gateways/draft-send/v1/llm/models') {
        return Promise.resolve(Response.json([{ id: 'fixture-model', displayName: 'Example' }]));
      }
      if (pathname === '/gateways/draft-send/v1/llm/agents/draft-agent/conversations/stream') {
        return new Promise((resolve) => {
          answerComposerSend = (response) => {
            answerComposerSend = undefined;
            resolve(response);
          };
        });
      }
      if (pathname.startsWith('/gateways/draft-send/v1/llm/agents/draft-agent/conversations')) {
        return Promise.resolve(Response.json([]));
      }
      return fetchOriginal(input, options);
    };
    return () => {
      answerComposerSend?.(Response.json({ error: 'Story closed.' }, { status: 400 }));
      window.fetch = fetchOriginal;
    };
  },
  play: async () => {
    const field = screen.getByRole('textbox', { name: 'Message Nova' });
    await userEvent.type(field, 'Hello');
    const send = screen.getByRole('button', { name: 'Send message' });
    await waitFor(() => expect(send).toBeEnabled());
    await userEvent.click(send);
    await expect(await screen.findByRole('button', { name: 'Stop Nova' })).toBeVisible();
    await expect(field).toHaveValue('');
    await expect(
      within(screen.getByRole('region', { name: 'Content' })).queryByRole('img', { name: 'Nova' }),
    ).not.toBeInTheDocument();
    await waitFor(() => expect(answerComposerSend).toBeDefined());
    answerComposerSend?.(Response.json({ error: 'Message refused.' }, { status: 400 }));
    await expect(await screen.findByRole('alert')).toHaveTextContent('Message refused.');
    await expect(field).toHaveValue('Hello');

    await userEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await waitFor(() => expect(answerComposerSend).toBeDefined());
    const { readable, writable } = new TransformStream<Uint8Array>();
    const stream = writable.getWriter();
    answerComposerSend?.(
      new Response(readable, { headers: { 'content-type': 'text/event-stream' } }),
    );
    const emit = (event: LlmStreamEvent) =>
      stream.write(
        new TextEncoder().encode(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`),
      );
    try {
      await emit({ type: 'conversation', conversationId: 'fixture-chat' });
      await emit({ type: 'text-delta', text: 'I will look that up.' });
      await emit({
        type: 'tool-call',
        toolName: 'call_mcp_tool',
        toolCallId: 'search-one',
        input: { id: 'research:web_search', arguments: { query: 'Spring flowers' } },
      });
      const log = within(screen.getByRole('log', { name: 'Conversation' }));
      await waitFor(() =>
        expect(log.getByText('Searching the web for Spring flowers…')).toBeVisible(),
      );
      const preamble = log.getByText('look', { selector: 'span' });
      const indicator = log.getByText('Searching the web for Spring flowers…');
      await expect(
        preamble.compareDocumentPosition(indicator) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      await expect(
        screen.queryByRole('region', { name: 'Conversation agent' }),
      ).not.toBeInTheDocument();
      await emit({
        type: 'tool-call',
        toolName: 'call_mcp_tool',
        toolCallId: 'search-two',
        input: { id: 'research:web_search', arguments: { query: 'Garden guides' } },
      });
      await emit({
        type: 'tool-result',
        toolName: 'call_mcp_tool',
        toolCallId: 'search-one',
        output: {
          data: { results: [{ title: 'Spring gardening', url: 'https://example.com/garden' }] },
        },
      });
      await emit({
        type: 'tool-result',
        toolName: 'call_mcp_tool',
        toolCallId: 'search-two',
        output: { data: { results: [] } },
      });
      const group = await log.findByRole('button', { name: 'Searched the web · 2' });
      await userEvent.click(group);
      await userEvent.click(
        log.getByRole('button', { name: 'Searched the web for Spring flowers' }),
      );
      const source = log.getByRole('link', { name: 'Spring gardening' });
      await expect(source).toHaveAttribute('href', 'https://example.com/garden');
      await userEvent.click(group);
      await waitFor(() => expect(source).not.toBeInTheDocument());
      await emit({ type: 'text-delta', text: 'A **helpful** reply' });
      await waitFor(() => expect(screen.getByText('helpful', { selector: 'span' })).toBeVisible());
      await expect(
        screen.getByText('helpful', { selector: 'span' }).closest('strong'),
      ).toBeInTheDocument();
      await expect(screen.queryByText('reply', { selector: 'span' })).not.toBeInTheDocument();
      await emit({ type: 'finish', reason: 'stop' });
      await waitFor(() => expect(screen.getByText('reply', { selector: 'span' })).toBeVisible());
      await expect(screen.queryByRole('button', { name: 'Stop Nova' })).not.toBeInTheDocument();
    } finally {
      // The client cancels the reader as soon as it receives the terminal event.
      await stream.close().catch(() => {});
    }
  },
};

/** The rail and sidebar free their space together. */
export const WithRail: Story = {
  args: { children: withRail },
  play: async () => {
    const rail = screen.getByRole('navigation', { name: 'Places' });
    await expect(rail.getBoundingClientRect().width).toBe(52);
    await expect(
      getComputedStyle(screen.getByRole('button', { name: 'Agents' })).backgroundColor,
    ).not.toBe('rgb(255, 255, 255)');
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
    <div className="h-dvh w-full max-w-xl bg-canvas text-ink">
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
