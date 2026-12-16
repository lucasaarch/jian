import type { LlmStreamEvent } from '@jian/protocol';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { Globe, House, Phone, Plus, Search, X } from 'lucide-react';
import { AnimatePresence, useIsPresent } from 'motion/react';
import { useState } from 'react';
import { expect, fireEvent, screen, userEvent, waitFor, within } from 'storybook/test';
import { useWorkspaceShell } from '../../hooks/workspace/useWorkspaceShell';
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
    await screen.findByRole('navigation', { name: 'Settings' });
    await userEvent.click(rail.getByRole('button', { name: 'Agents' }));
    await screen.findByRole('navigation', { name: 'Agents' });
    await waitFor(() => expect(place).toHaveTextContent('recent-thread'));
    await waitFor(() => expect(disclosure()).toHaveAttribute('aria-expanded', 'true'));
    await waitFor(() => expect(thread()).toHaveAttribute('aria-current', 'page'));
  },
};

export const CollapseAndResize: Story = {
  play: async () => {
    await userEvent.click(screen.getByRole('button', { name: 'Hide sidebar' }));
    await waitFor(() =>
      expect(screen.getByText('Sidebar body').closest('aside')).toHaveAttribute('inert'),
    );
    fireEvent.keyDown(document, { key: 'b', metaKey: true, ctrlKey: true });
    await waitFor(() =>
      expect(screen.getByRole('complementary', { name: 'Sidebar' })).not.toHaveAttribute('inert'),
    );
    const edge = screen.getByRole('separator', { name: 'Resize sidebar' });
    // Unless it is prevented, a drag selects the text it passes over.
    await expect(fireEvent.mouseDown(edge)).toBe(false);
    edge.focus();
    await userEvent.keyboard('{ArrowRight}');
    await expect(useShellStore.getState().sidebarWidth).not.toBeNull();
    fireEvent.doubleClick(edge);
    await expect(useShellStore.getState().sidebarWidth).toBeNull();
    fireEvent.keyDown(document, { key: 'b', metaKey: true, ctrlKey: true, shiftKey: true });
    await waitFor(() =>
      expect(screen.getByText('Inspector body').closest('aside')).toHaveAttribute('inert'),
    );
    fireEvent.keyDown(document, { key: 'b', metaKey: true, ctrlKey: true, shiftKey: true });
    await waitFor(() =>
      expect(screen.getByRole('complementary', { name: 'Inspector' })).not.toHaveAttribute('inert'),
    );
  },
};

/** A view that declares no inspector has none, and whether it was open is kept for the next. */
export const InspectorComesFromTheView: Story = {
  play: async () => {
    const toggle = screen.getByRole('button', { name: 'Toggle having an inspector' });
    await userEvent.click(toggle);
    await waitFor(() => expect(screen.queryByText('Inspector body')).not.toBeInTheDocument());
    await userEvent.click(toggle);
    const inspector = await screen.findByRole('complementary', { name: 'Inspector' });
    await expect(inspector).not.toHaveAttribute('inert');
  },
};

export const InspectorToggle: Story = {
  play: async () => {
    const close = await screen.findByRole('button', { name: 'Close inspector' });
    await userEvent.click(close);
    await waitFor(() =>
      expect(screen.getByText('Inspector body').closest('aside')).toHaveAttribute('inert'),
    );
    const open = await screen.findByRole('button', { name: 'Open inspector' });
    await userEvent.click(open);
    await screen.findByRole('button', { name: 'Close inspector' });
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
  tags: ['!test'],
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
          agent={{ id: 'new-agent', name: 'Nova', avatar: null }}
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
    const loading = await screen.findByText('Loading models');
    await expect(loading).toHaveAttribute('role', 'status');
    finishArrivalModels?.();
    const model = await screen.findByRole('button', { name: 'Model settings: Choose a model' });
    await expect(loading).toBeEmptyDOMElement();
    await expect(model).toBeVisible();
  },
};

let answerComposerSend: ((response: Response) => void) | undefined;

export const ComposerClearsOnSend: Story = {
  args: {
    contentVeil: false,
    children: (
      <AgentPage
        agent={{ id: 'draft-agent', name: 'Nova', avatar: null }}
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
    await screen.findByRole('alert');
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
      const log = within(screen.getByRole('log', { name: 'Conversation' }));
      await expect(await log.findByRole('status')).not.toBeEmptyDOMElement();
      await emit({ type: 'text-delta', text: 'I will look that up.' });
      await waitFor(() => expect(log.queryByRole('status')).not.toBeInTheDocument());
      const firstSearch = {
        type: 'tool-call',
        toolName: 'call_mcp_tool',
        toolCallId: 'search-one',
        input: { id: 'research:web_search', arguments: { query: 'Spring flowers' } },
      } as const;
      await emit({ ...firstSearch, phase: 'queued' });
      await expect(
        screen.queryByRole('region', { name: 'Conversation agent' }),
      ).not.toBeInTheDocument();
      const secondSearch = {
        type: 'tool-call',
        toolName: 'call_mcp_tool',
        toolCallId: 'search-two',
        input: { id: 'research:web_search', arguments: { query: 'Garden guides' } },
      } as const;
      await emit({ ...secondSearch, phase: 'queued' });
      await emit({ ...firstSearch, phase: 'running' });
      await waitFor(() => expect(log.getByRole('status')).toHaveTextContent('Spring flowers'));
      await emit({
        type: 'tool-result',
        toolName: 'call_mcp_tool',
        toolCallId: 'search-one',
        output: {
          data: { results: [{ title: 'Spring gardening', url: 'https://example.com/garden' }] },
        },
      });
      await emit({ ...secondSearch, phase: 'running' });
      await waitFor(() => expect(log.getByRole('status')).toHaveTextContent('Garden guides'));
      await emit({
        type: 'tool-result',
        toolName: 'call_mcp_tool',
        toolCallId: 'search-two',
        output: { data: { results: [] } },
      });
      await waitFor(() => expect(log.getByRole('status')).not.toHaveTextContent('Garden guides'));
      await userEvent.click(log.getByRole('button', { name: 'Reviewing tool results' }));
      const group = await log.findByRole('button', { name: 'Searched the web · 2' });
      await userEvent.click(group);
      await userEvent.click(
        log.getByRole('button', { name: 'Searched the web for Spring flowers' }),
      );
      const source = log.getByRole('link', { name: 'Spring gardening' });
      await expect(source).toHaveAttribute('href', 'https://example.com/garden');
      await userEvent.click(group);
      await waitFor(() => expect(source).not.toBeInTheDocument());
      const update = 'I found a guide. I will save it.';
      await emit({ type: 'text-delta', text: update });
      await log.findByText(
        (_text, node) => node?.tagName === 'P' && node.textContent?.startsWith('I found a guide.'),
      );
      const save = {
        type: 'tool-call',
        toolName: 'remember',
        toolCallId: 'memory',
        input: { key: 'fixture' },
      } as const;
      await emit({ ...save, phase: 'queued' });
      await emit({ ...save, phase: 'running' });
      const progressMessage = await log.findByText(
        (_text, node) => node?.tagName === 'P' && node.textContent === update,
      );
      await waitFor(() => expect(log.getByRole('status')).toHaveTextContent('Saving a memory'));
      const progress = log.getByRole('status');
      await expect(
        progressMessage.compareDocumentPosition(progress) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      await emit({
        type: 'tool-result',
        toolName: 'remember',
        toolCallId: 'memory',
        output: { key: 'fixture' },
      });
      await emit({ type: 'text-delta', text: 'A **helpful** reply' });
      await waitFor(() => expect(screen.getByRole('button', { name: 'Stop Nova' })).toBeEnabled());
      await emit({ type: 'finish', reason: 'stop' });
      await waitFor(() =>
        expect(screen.queryByRole('button', { name: 'Stop Nova' })).not.toBeInTheDocument(),
      );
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
    await userEvent.click(screen.getByRole('button', { name: 'Hide sidebar' }));
    await waitFor(() =>
      expect(screen.getByText('Sidebar body').closest('aside')).toHaveAttribute('inert'),
    );
    await waitFor(() => expect(rail).toHaveAttribute('inert'));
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
    await waitFor(() =>
      expect(screen.getByRole('complementary', { name: 'Sidebar' })).not.toHaveAttribute('inert'),
    );
    await expect(screen.getByRole('button', { name: 'Close sidebar' })).toBeVisible();
    await expect(screen.queryByRole('separator', { name: 'Resize sidebar' })).toBeNull();
    await userEvent.keyboard('{Escape}');
    await waitFor(() =>
      expect(screen.getByText('Sidebar body').closest('aside')).toHaveAttribute('inert'),
    );
    await expect(useShellStore.getState().sidebarOpen).toBe(true);
  },
};
