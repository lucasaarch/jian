import type { ListConversationsResponse, LlmStreamEvent } from '@jian/protocol';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fireEvent, screen, userEvent, waitFor, within } from 'storybook/test';
import { useWorkspaceShell } from '../../hooks/workspace/useWorkspaceShell';
import { clearConversationPins, toggleConversationPin } from '../../stores/conversationPinsStore';
import { clearConversationRead } from '../../stores/conversationReadStore';
import { useGatewaysStore } from '../../stores/gatewaysStore';
import { useShellStore } from '../../stores/shellStore';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { Shell } from '../shell/Shell';
import { WorkspaceContent } from './WorkspaceContent';
import { WorkspacePages } from './WorkspacePages';
import { WorkspaceSidebar } from './WorkspaceSidebar';

const gatewayId = 'completion-test';
const agentId = 'mira';
const createdAt = '2026-09-01T10:00:00.000Z';
let finishTurn: (() => void) | undefined;
let submittedTo: string | undefined;
let releaseHistory: (() => void) | undefined;

function CompletionExample() {
  const model = useWorkspaceShell(true);
  return (
    <div className="h-dvh bg-canvas text-ink">
      <Shell>
        <WorkspaceSidebar
          navigation={model.navigation}
          agentList={{ ...model.agentList, onCreate: () => {} }}
        />
        <WorkspacePages view={model.pageView}>
          <WorkspaceContent model={model} />
        </WorkspacePages>
      </Shell>
    </div>
  );
}

const meta = {
  title: 'Components/Thread Completion',
  component: CompletionExample,
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof CompletionExample>;

export default meta;

export const ReadOnEntryOrExit: StoryObj<typeof meta> = {
  beforeEach: () => {
    const priorShell = useShellStore.getState();
    useShellStore.setState({ sidebarOpen: true, sidebarWidth: null, inspectorOpen: false });
    const priorWorkspace = useWorkspaceStore.getState();
    const { gateways } = useGatewaysStore.getState();
    const fetch = window.fetch;
    const prefix = `/gateways/${gatewayId}/v1`;
    const conversations = `${prefix}/llm/agents/${agentId}/conversations`;
    let completions = 0;
    let threads: ListConversationsResponse = [
      { id: 'waiting', title: 'Waiting thread', status: 'pending', createdAt, archived: false },
      { id: 'pinned', title: 'Pinned thread', status: 'idle', createdAt, archived: false },
      { id: 'first', title: 'First thread', status: 'idle', createdAt, archived: false },
    ];
    let history: unknown[] = [];
    const newHistory = new Promise<void>((resolve) => {
      releaseHistory = resolve;
    });
    const agent = { id: agentId, name: 'Mira', archived: false, avatar: null };
    window.fetch = async (input, options) => {
      const request = input instanceof Request ? input : new Request(input, options);
      const { pathname } = new URL(request.url);
      if (pathname === `${prefix}/agents`) return Response.json([agent]);
      if (pathname === `${prefix}/providers`) {
        return Response.json([
          { id: 'example-account', provider: 'openai', label: 'Example', active: true },
        ]);
      }
      if (pathname === `${prefix}/llm/models`)
        return Response.json([{ id: 'example-model', displayName: 'Example' }]);
      if (pathname === conversations) return Response.json(threads);
      if (pathname === `${conversations}/stream`) {
        const body = await request.json();
        const id = body.conversationId ?? 'new-thread';
        submittedTo = id;
        threads = threads.map((thread) =>
          thread.id === id ? { ...thread, status: 'running' } : thread,
        );
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              const emit = (event: LlmStreamEvent) =>
                controller.enqueue(
                  new TextEncoder().encode(
                    `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`,
                  ),
                );
              emit({ type: 'conversation', conversationId: id });
              finishTurn = () => {
                if (request.signal.aborted) throw new Error('Navigation aborted the turn.');
                finishTurn = undefined;
                const lastCompletedAt = new Date(Date.now() + completions++).toISOString();
                const thread = threads.find((thread) => thread.id === id) ?? {
                  id,
                  title: 'New thread',
                  createdAt,
                  archived: false,
                };
                threads = [
                  { ...thread, status: 'done', lastCompletedAt },
                  ...threads.filter((thread) => thread.id !== id),
                ];
                history = [
                  {
                    id: 'prompt',
                    role: 'user',
                    content: 'Write an update.',
                    createdAt: new Date(Date.parse(lastCompletedAt) - 1_500).toISOString(),
                  },
                  {
                    id: 'reply',
                    role: 'assistant',
                    content: id === 'new-thread' ? 'The update is ready.' : 'Update ready.',
                    createdAt: lastCompletedAt,
                  },
                ];
                emit({ type: 'text-delta', text: 'Update ready.' });
                emit({ type: 'finish', reason: 'stop' });
                controller.close();
              };
            },
          }),
          { headers: { 'content-type': 'text/event-stream' } },
        );
      }
      if (pathname === `${conversations}/new-thread`) await newHistory;
      if (pathname.startsWith(`${conversations}/`)) return Response.json(history);
      if (/\/agents\/[^/]+\/defaults$/.test(pathname))
        return Response.json({
          effective: {
            conversationModel: {
              accountId: 'example-account',
              provider: 'openai',
              modelId: 'example-model',
            },
          },
          overrides: {},
          inherited: {},
        });
      if (pathname === `${prefix}/settings/defaults`) return Response.json({});
      return fetch(input, options);
    };
    useGatewaysStore
      .getState()
      .setConnections([{ id: gatewayId, kind: 'local', name: 'This device' }]);
    useGatewaysStore.getState().setStatus(gatewayId, 'connected');
    useWorkspaceStore.setState({ preferences: {}, restoreLastConversation: true });
    useWorkspaceStore
      .getState()
      .selectConversation({ gatewayId, agentId, conversationId: 'first' });
    useWorkspaceStore.getState().toggleAgentThreads(gatewayId, agentId);
    toggleConversationPin(gatewayId, agentId, 'pinned');
    return () => {
      window.fetch = fetch;
      useGatewaysStore.setState({ gateways });
      useWorkspaceStore.setState(priorWorkspace);
      useShellStore.setState(priorShell);
      clearConversationPins(gatewayId, agentId);
      clearConversationRead(gatewayId, agentId);
      finishTurn = undefined;
      submittedTo = undefined;
      releaseHistory?.();
      releaseHistory = undefined;
    };
  },
  play: async () => {
    const device = within(await screen.findByRole('region', { name: 'This device' }));
    const first = (status: string) =>
      device.findByRole(
        'button',
        { name: new RegExp(`^${status} First thread`) },
        { timeout: 5_000 },
      );
    const waiting = () => device.getByRole('button', { name: /^Waiting for input Waiting thread/ });
    const composer = () => screen.getByRole('textbox', { name: 'Message Mira' });
    const select = async (row: HTMLElement, id: string) => {
      const previous = screen.queryByRole('textbox', { name: 'Message Mira' });
      const wasSelected = useWorkspaceStore.getState().selection?.conversationId === id;
      await userEvent.click(row);
      await waitFor(() => expect(useWorkspaceStore.getState().selection?.conversationId).toBe(id));
      if (previous && !wasSelected) await waitFor(() => expect(previous).not.toBeInTheDocument());
    };
    const submit = async (expectedThread = 'first') => {
      await screen.findByRole('button', { name: /^Model settings: Example/ }, { timeout: 5_000 });
      // A previous turn can still expose steering while its completion settles.
      await screen.findByRole('button', { name: 'Send message' }, { timeout: 5_000 });
      await waitFor(() => expect(composer()).toBeEnabled());
      // This story tests completion, not keystroke delivery during composer remounts.
      fireEvent.change(composer(), { target: { value: 'Write an update.' } });
      const send = await waitFor(
        () => {
          expect(composer()).toHaveValue('Write an update.');
          const button = screen.getByRole('button', { name: 'Send message' });
          expect(button).toBeEnabled();
          return button;
        },
        { timeout: 5_000 },
      );
      await userEvent.click(send);
      await waitFor(() => expect(finishTurn).toBeDefined(), { timeout: 5_000 });
      await expect(submittedTo).toBe(expectedThread);
    };

    await select(await first('Idle'), 'first');
    await submit();
    await expect(await first('Running')).toBeVisible();
    const originalComposer = screen.getByRole('textbox', { name: 'Message Mira' });
    await select(waiting(), 'waiting');
    await waitFor(() => expect(originalComposer).not.toBeInTheDocument());
    await waitFor(() => expect(waiting()).toHaveAttribute('aria-current', 'page'));
    await expect(await first('Running')).toBeVisible();
    finishTurn?.();

    const completed = await first('Done');
    const pinned = device.getByRole('button', { name: /^Idle Pinned thread/ });
    await expect(
      pinned.compareDocumentPosition(completed) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await expect(
      completed.compareDocumentPosition(waiting()) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await select(completed, 'first');
    await expect(await first('Idle')).toBeVisible();

    await submit();
    finishTurn?.();
    await expect(await first('Done')).toBeVisible();
    await select(waiting(), 'waiting');
    await expect(await first('Idle')).toBeVisible();
    await expect(waiting()).toBeVisible();

    await select(await first('Idle'), 'first');
    await submit();
    finishTurn?.();
    await expect(await first('Done')).toBeVisible();
    await submit();
    await expect(await first('Running')).toBeVisible();
    finishTurn?.();
    await expect(await first('Done')).toBeVisible();
    fireEvent.click(device.getByLabelText('New chat with Mira'));
    await screen.findByRole('region', { name: 'Agent introduction' });
    await submit('new-thread');
    const liveLog = await screen.findByRole('log', { name: 'Conversation' });
    const liveComposer = screen.getByRole('textbox', { name: 'Message Mira' });
    finishTurn?.();
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: 'Agent introduction' })).not.toBeInTheDocument(),
    );
    // The completed stream hands the draft to the saved thread before the composer returns to idle.
    await screen.findByRole('button', { name: 'Send message' }, { timeout: 5_000 });
    await waitFor(
      () =>
        expect(device.getByRole('button', { name: /^Done New thread/ })).toHaveAttribute(
          'aria-current',
          'page',
        ),
      { timeout: 3_000 },
    );
    const generated = device.getByRole('button', { name: /^Done New thread/ });
    await expect(generated).toBeVisible();
    await expect(screen.getByRole('log', { name: 'Conversation' })).toBe(liveLog);
    await expect(screen.getByRole('textbox', { name: 'Message Mira' })).toBe(liveComposer);
    await expect(liveLog).toHaveTextContent('Update ready.');
    await expect(screen.queryByRole('status', { name: 'Loading messages' })).toBeNull();
    releaseHistory?.();
    await expect(await within(liveLog).findByText('The update is ready.')).toBeVisible();
    await expect(screen.getByRole('log', { name: 'Conversation' })).toBe(liveLog);
  },
};
