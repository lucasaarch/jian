import type { Meta, StoryObj } from '@storybook/react-vite';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { expect, screen, waitFor, within } from 'storybook/test';
import { refreshConversation } from '../../queries/conversations';
import { useGatewaysStore } from '../../stores/gatewaysStore';
import { useShellStore } from '../../stores/shellStore';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { installBrowserFixture } from '../workspace/browserFixture';
import { WorkspaceShell } from '../workspace/WorkspaceShell';

const agent = { id: 'voice-agent', name: 'Mira', avatar: null, role: 'developer' as const };
const otherAgent = { ...agent, id: 'other-agent', name: 'Basil' };
const gatewayId = 'voice-fixture';
const prefix = `/gateways/${gatewayId}/v1`;
const otherGatewayId = 'voice-secondary';
const otherPrefix = `/gateways/${otherGatewayId}/v1`;
const voicePath = '/media/live';
const transcriptPath = '/media/transcriptions';
const agentPath = `/agents/${agent.id}`;
const chatPath = `/llm${agentPath}/conversations`;
const otherChatPath = `/llm/agents/${otherAgent.id}/conversations`;
const otherThread = {
  id: 'basil-thread',
  title: 'Basil thread',
  createdAt: '2026-12-12T12:00:00Z',
  archived: false,
  status: 'done',
};
const sessionId = 'call-fixture';
const recordedConversation = 'recorded-thread';
const replyText = 'Voice note received.';
let submittedNote: unknown;
let submittedLiveMessage: { id: string; content: unknown } | undefined;
let finishLiveWork: (() => void) | undefined;
let callTrack: MediaStreamTrack | undefined;
let uploadedAudio = 0;
let connectCall: (() => void) | undefined;
let callsStarted = 0;
let recapSummary: string | undefined;
let finishSummary: (() => Promise<unknown>) | undefined;
const backend = { provider: 'openai', accountId: 'chat-account', modelId: 'chat-model' };
const voice = { provider: 'xai', accountId: 'call-account', voiceId: 'ara', language: 'pt-BR' };
const defaults = {
  conversationModel: backend,
  webSearchProvider: null,
  liveVoice: voice,
  audioAccountId: voice.accountId,
  imageGenerationModel: null,
  speech: null,
};
const encoder = new TextEncoder();

function frame(event: Record<string, unknown>, named = false) {
  const name = named ? `event: ${event.type}\n` : '';
  return encoder.encode(`${name}data: ${JSON.stringify(event)}\n\n`);
}

async function observeVeilDuring(navigate: () => Promise<unknown>) {
  const content = screen.getByRole('region', { name: 'Content' });
  const readings = new Set<number>();
  let frame = 0;
  const sample = () => {
    const layer = content.querySelector('[data-veil="top"] > div');
    if (layer) readings.add(Number(getComputedStyle(layer).opacity));
    frame = requestAnimationFrame(sample);
  };
  frame = requestAnimationFrame(sample);
  try {
    await navigate();
  } finally {
    cancelAnimationFrame(frame);
  }
  return [...readings];
}

function Example() {
  const client = useQueryClient();
  useEffect(() => {
    finishSummary = () => {
      recapSummary = 'Both participants checked the audio.';
      return refreshConversation(client, gatewayId, agent.id, recordedConversation);
    };
    return () => {
      finishSummary = undefined;
    };
  }, [client]);
  return (
    <div className="relative h-dvh bg-canvas text-ink">
      <WorkspaceShell />
    </div>
  );
}

const meta = {
  title: 'Components/Live voice',
  component: Example,
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof Example>;

export default meta;

export const ToolbarCallAndVoiceNote: StoryObj<typeof meta> = {
  beforeEach: () => {
    const restoreBrowser = installBrowserFixture();
    submittedNote = undefined;
    submittedLiveMessage = undefined;
    finishLiveWork = undefined;
    callTrack = undefined;
    uploadedAudio = 0;
    connectCall = undefined;
    callsStarted = 0;
    recapSummary = undefined;
    const priorWorkspace = useWorkspaceStore.getState();
    const priorShell = useShellStore.getState();
    const { gateways } = useGatewaysStore.getState();
    useWorkspaceStore.setState({
      selection: null,
      lastAgent: { gatewayId, agentId: agent.id },
      preferences: {
        [gatewayId]: { [agent.id]: { expanded: true } },
        [otherGatewayId]: { [otherAgent.id]: { expanded: true } },
      },
    });
    useShellStore.setState({
      sidebarOpen: true,
      inspectorOpen: false,
      sidebarWidth: null,
      inspectorWidth: null,
    });
    useGatewaysStore.getState().setConnections([
      { id: gatewayId, kind: 'local', name: 'This device' },
      { id: otherGatewayId, kind: 'remote', name: 'Studio gateway' },
    ]);
    useGatewaysStore.getState().setStatus(gatewayId, 'connected');
    useGatewaysStore.getState().setStatus(otherGatewayId, 'connected');
    const fetchOriginal = window.fetch;
    const media = navigator.mediaDevices;
    const getOriginal = media.getUserMedia;
    const sources: { context: AudioContext; stream: MediaStream }[] = [];
    media.getUserMedia = async () => {
      const context = new AudioContext();
      const output = context.createMediaStreamDestination();
      const oscillator = context.createOscillator();
      oscillator.connect(output);
      oscillator.start();
      await context.resume();
      sources.push({ context, stream: output.stream });
      callTrack ??= output.stream.getAudioTracks()[0];
      return output.stream;
    };

    let callEvents: ReadableStreamDefaultController<Uint8Array> | undefined;
    let sentCaption = false;
    let savedCall = false;
    window.fetch = async (input, options) => {
      const request = input instanceof Request ? input : new Request(input, options);
      const { pathname, searchParams } = new URL(request.url);
      const alternate = pathname.startsWith(otherPrefix);
      if (!alternate && !pathname.startsWith(prefix)) return fetchOriginal(input, options);
      switch (pathname.slice(alternate ? otherPrefix.length : prefix.length)) {
        case '/agents':
          return Response.json([alternate ? otherAgent : agent]);
        case '/projects/github/repositories':
          return Response.json({
            connected: false,
            incomplete: false,
            hasMore: false,
            repositories: [],
          });
        case '/providers':
          return Response.json([
            {
              id: voice.accountId,
              label: 'Grok calls',
              provider: voice.provider,
              mode: 'api',
              active: true,
            },
            {
              id: backend.accountId,
              label: 'Chat',
              provider: backend.provider,
              mode: 'api',
              active: true,
            },
          ]);
        case '/llm/models':
          return Response.json(
            searchParams.get('accountId') === backend.accountId
              ? [{ id: backend.modelId, displayName: 'Chat model' }]
              : alternate
                ? []
                : [{ id: 'alternate-model', displayName: 'Alternate model' }],
          );
        case `${agentPath}/defaults`:
        case `/agents/${otherAgent.id}/defaults`:
          return Response.json({ inherited: defaults, overrides: {}, effective: defaults });
        case chatPath:
          return Response.json(
            savedCall
              ? [
                  {
                    id: recordedConversation,
                    title: 'Saved call',
                    createdAt: '2026-12-12T12:00:00Z',
                    archived: false,
                    status: 'done',
                  },
                ]
              : [],
          );
        case otherChatPath:
          return Response.json([otherThread]);
        case `${otherChatPath}/${otherThread.id}`:
          return Response.json([
            {
              id: 'basil-reply',
              role: 'assistant',
              content: 'Welcome to my thread.',
              createdAt: otherThread.createdAt,
            },
          ]);
        case voicePath:
          callsStarted++;
          expect(alternate).toBe(false);
          expect(await request.json()).toMatchObject({ ...voice, backend });
          return new Response(
            new ReadableStream({
              start(controller) {
                callEvents = controller;
                connectCall = () => controller.enqueue(frame({ type: 'ready', sessionId }));
                finishLiveWork = () =>
                  controller.enqueue(frame({ type: 'working', active: false }));
              },
            }),
            { headers: { 'content-type': 'text/event-stream' } },
          );
        case `${voicePath}/${sessionId}/audio`:
          expect((await request.json()).frames[0]).toHaveLength(6400);
          uploadedAudio++;
          if (!sentCaption) {
            sentCaption = true;
            callEvents?.enqueue(
              frame({ type: 'transcript', role: 'user', text: 'Test microphone.' }),
            );
            callEvents?.enqueue(frame({ type: 'working', active: true }));
          }
          return new Response(null, { status: 204 });
        case `${voicePath}/${sessionId}/message`:
          submittedLiveMessage = await request.json();
          return Response.json(
            { conversationId: recordedConversation, delegated: true },
            { status: 202 },
          );
        case `${voicePath}/${sessionId}`:
          callEvents?.close();
          callEvents = undefined;
          connectCall = undefined;
          savedCall = true;
          return Response.json({ conversationId: recordedConversation });
        case transcriptPath: {
          const recording = await request.json();
          expect(recording.mediaType).toBe('audio/webm');
          expect(recording.data.length).toBeGreaterThan(0);
          return Response.json({ text: 'A recorded note.' });
        }
        case `${chatPath}/${recordedConversation}`:
          return Response.json([
            ...Array.from({ length: 24 }, (_, index) => ({
              id: `prior-message-${index}`,
              role: 'assistant',
              content:
                index === 0
                  ? 'See the [meeting notes](https://example.com/notes).'
                  : `Earlier message ${index + 1}.`,
            })),
            ...(submittedLiveMessage
              ? [{ ...submittedLiveMessage, role: 'user', liveDelegated: true }]
              : []),
            {
              id: 'saved-call',
              role: 'user',
              content: 'Test microphone.',
              liveCall: { durationMs: 12_000, summary: recapSummary },
            },
            ...(submittedNote
              ? [{ id: 'saved-reply', role: 'assistant', content: replyText }]
              : []),
          ]);
        case `${chatPath}/stream`: {
          const { messages } = await request.json();
          submittedNote = messages[0]?.content[0];
          const conversationId = recordedConversation;
          return new Response(
            [
              frame({ type: 'conversation', conversationId }, true),
              frame({ type: 'text-delta', text: replyText }, true),
              frame({ type: 'finish', reason: 'stop' }, true),
            ]
              .map((bytes) => new TextDecoder().decode(bytes))
              .join(''),
            { headers: { 'content-type': 'text/event-stream' } },
          );
        }
        default:
          return Response.json([]);
      }
    };
    return () => {
      restoreBrowser();
      window.fetch = fetchOriginal;
      media.getUserMedia = getOriginal;
      useGatewaysStore.setState({ gateways });
      useWorkspaceStore.setState(priorWorkspace);
      useShellStore.setState(priorShell);
      for (const { context, stream } of sources) {
        for (const track of stream.getTracks()) track.stop();
        void context.close();
      }
    };
  },
  play: async ({ userEvent }) => {
    const startButton = () => screen.getByRole('button', { name: 'Start live voice' });
    const findComposer = (name: string) =>
      screen.findByRole('textbox', { name: `Message ${name}` });
    await findComposer('Mira');
    await waitFor(() => expect(startButton(), 'Start in Mira’s chat').toBeEnabled(), {
      timeout: 3_000,
    });
    const start = startButton();
    const toolbar = start.closest<HTMLElement>('[data-toolbar="content"]');
    if (!toolbar) throw new Error('Expected the chat toolbar.');
    const inspector = within(toolbar).getByRole('button', { name: 'Show browser' });
    let composer = within(screen.getByRole('region', { name: 'Conversation composer' }));
    const microphone = composer.getByRole('button', { name: 'Record a voice note' });
    const attachment = composer.getByRole('button', { name: 'Attach files' });
    await expect(getComputedStyle(microphone).borderRadius).toBe(
      getComputedStyle(attachment).borderRadius,
    );
    await expect(start.closest('[data-toolbar]')).toBe(inspector.closest('[data-toolbar]'));
    await expect(
      inspector.getBoundingClientRect().left - start.getBoundingClientRect().right,
    ).toBeCloseTo(8, 1);
    await expect(
      composer.queryByRole('button', { name: 'Start live voice' }),
    ).not.toBeInTheDocument();
    const introduction = () => screen.getByRole('region', { name: 'Agent introduction' });
    await waitFor(() => expect(introduction()).toBeVisible());
    await userEvent.click(start);

    const hudElement = await screen.findByRole('region', { name: 'Live call' });
    await waitFor(() => expect(hudElement.parentElement).toHaveStyle({ opacity: '1' }));
    const hud = within(hudElement);
    const end = hud.getByRole('button', { name: 'End live call' });
    const layout = () => {
      const { width, height, top, right } = hudElement.getBoundingClientRect();
      const endBounds = end.getBoundingClientRect();
      return { width, height, top, endLeft: endBounds.left, rightInset: right - endBounds.right };
    };
    await expect(hud.getByRole('status')).toHaveTextContent('Connecting…');
    await expect(hud.getByRole('img', { name: 'Connecting audio' })).toBeVisible();
    await expect(hud.getByRole('button', { name: 'Mute microphone' })).toBeDisabled();
    await expect(hud.queryByText('Grok Voice')).not.toBeInTheDocument();
    const connectingLayout = layout();
    await waitFor(() => expect(introduction()).toBeVisible());
    await expect(hud.queryByRole('img', { name: 'Mira' })).not.toBeInTheDocument();
    const hudStyle = getComputedStyle(hudElement);
    await expect(connectingLayout.rightInset).toBeCloseTo(
      Number.parseFloat(hudStyle.paddingRight) + Number.parseFloat(hudStyle.borderRightWidth),
    );
    await waitFor(() => expect(connectCall).toBeDefined());
    connectCall?.();
    await waitFor(() => expect(hud.getByRole('status')).toHaveTextContent('Agent working…'), {
      timeout: 3_000,
    });
    await expect(screen.queryByText(/Test microphone/)).not.toBeInTheDocument();
    await expect(hud.getByRole('img', { name: 'Microphone level' })).toBeVisible();
    await expect(layout()).toEqual(connectingLayout);
    await expect(microphone).toBeDisabled();
    await userEvent.click(hud.getByRole('button', { name: 'Mute microphone' }));
    await expect(callTrack?.enabled).toBe(false);
    await expect(hud.getByRole('img', { name: 'Microphone muted' })).toBeVisible();
    await expect(layout()).toEqual(connectingLayout);
    const sentWhileMuted = uploadedAudio;
    await new Promise((resolve) => setTimeout(resolve, 300));
    await expect(uploadedAudio).toBe(sentWhileMuted);
    await userEvent.click(hud.getByRole('button', { name: 'Unmute microphone' }));
    await expect(callTrack?.enabled).toBe(true);
    await expect(layout()).toEqual(connectingLayout);
    await waitFor(() => expect(uploadedAudio).toBeGreaterThan(sentWhileMuted));
    finishLiveWork?.();
    const files = composer.getByLabelText('Files to attach');
    await waitFor(() => expect(attachment).toBeEnabled());
    await userEvent.upload(
      files,
      new File([new Uint8Array([137, 80, 78, 71])], 'fixture.png', { type: 'image/png' }),
    );
    await userEvent.type(
      composer.getByRole('textbox', { name: 'Message Mira' }),
      'Describe this screenshot.',
    );
    await userEvent.click(composer.getByRole('button', { name: 'Send message' }));
    await waitFor(
      () => expect(screen.getByText('Sent to the chat model for analysis')).toBeVisible(),
      { timeout: 3000 },
    );
    await expect(submittedLiveMessage?.content).toEqual([
      { type: 'text', text: 'Describe this screenshot.' },
      { type: 'image', filename: 'fixture.png', mediaType: 'image/png', data: 'iVBORw==' },
    ]);
    await expect(submittedNote).toBeUndefined();
    await userEvent.click(screen.getByRole('button', { name: 'Show live call controls' }));
    await expect(end).toHaveFocus();

    const rail = within(screen.getByRole('navigation', { name: 'Places' }));
    const settings = rail.getByRole('button', { name: 'Settings' });
    const findSettings = () => screen.findByRole('heading', { name: 'General' });
    const exitingVeil = await observeVeilDuring(async () => {
      await userEvent.click(settings);
      await findSettings();
    });
    await expect(
      exitingVeil.some((opacity) => opacity > 0 && opacity < 1),
      `Veil exit readings: ${exitingVeil}`,
    ).toBe(true);
    await expect(screen.getByRole('button', { name: 'End live call' })).toBe(end);
    await expect(layout()).toEqual(connectingLayout);
    const uploadsInSettings = uploadedAudio;
    await waitFor(() => expect(uploadedAudio).toBeGreaterThan(uploadsInSettings));

    // Keep the call active across navigation without queuing real-time PCM
    // while a busy browser renders the other workspace.
    await userEvent.click(hud.getByRole('button', { name: 'Mute microphone' }));
    const goToAgents = () => userEvent.click(rail.getByRole('button', { name: 'Agents' }));
    const enteringVeil = await observeVeilDuring(async () => {
      await goToAgents();
      await findComposer('Mira');
      await waitFor(() =>
        expect(
          screen.getByRole('region', { name: 'Content' }).querySelector('[data-veil="top"] > div'),
        ).toHaveStyle({ opacity: '1' }),
      );
    });
    await expect(enteringVeil[0], `Veil entry readings: ${enteringVeil}`).toBeLessThan(1);
    await expect(
      enteringVeil.some((opacity) => opacity > 0 && opacity < 1),
      `Veil entry readings: ${enteringVeil}`,
    ).toBe(true);
    const sidebar = within(await screen.findByRole('complementary', { name: 'Sidebar' }));
    await userEvent.click(await sidebar.findByRole('button', { name: 'Basil' }));
    await findComposer('Basil');
    await userEvent.click(await sidebar.findByText(otherThread.title));
    await screen.findByText('Welcome to my thread.');
    await expect(
      await screen.findByRole('button', { name: 'Another live call is active' }),
    ).toBeDisabled();
    await expect(screen.queryByRole('img', { name: 'Basil' })).not.toBeInTheDocument();
    await expect(layout()).toEqual(connectingLayout);
    await expect(callsStarted).toBe(1);
    await expect(hud.getByRole('button', { name: 'Unmute microphone' })).toBeVisible();

    await userEvent.click(settings);
    await findSettings();
    await expect(layout()).toEqual(connectingLayout);
    await userEvent.click(end);
    await waitFor(() => expect(hudElement).not.toBeInTheDocument());
    await expect(screen.getByRole('heading', { name: 'General' })).toBeInTheDocument();
    await goToAgents();
    await findComposer('Basil');
    await waitFor(() => expect(startButton(), 'Start in Basil’s chat after hang-up').toBeEnabled());
    await userEvent.click(await sidebar.findByRole('button', { name: 'Mira' }));
    await userEvent.click(await sidebar.findByText('Saved call'));
    const recap = await screen.findByRole('article', { name: 'Call ended' });
    await expect(recap).toHaveTextContent('0:12');
    await expect(within(recap).getByRole('status')).toHaveTextContent('Summarizing…');
    await finishSummary?.();
    await waitFor(() => expect(recap).toHaveTextContent('Both participants checked the audio.'));
    const firstRevealedWord = recap.querySelector('.chat-word-in');
    await expect(firstRevealedWord).toHaveTextContent('Both');
    if (!firstRevealedWord) throw new Error('Expected an animated summary word.');
    await expect(getComputedStyle(firstRevealedWord).animationName).toBe('chat-word-in');
    await expect(within(recap).queryByRole('status')).not.toBeInTheDocument();
    await expect(screen.queryByText('Test microphone.')).not.toBeInTheDocument();

    await waitFor(() => expect(startButton()).toBeEnabled());
    const scroller = screen.getByRole('log', { name: 'Conversation' }).parentElement?.parentElement;
    if (!scroller) throw new Error('Expected the conversation scroller.');
    await expect(scroller.scrollHeight).toBeGreaterThan(scroller.clientHeight);
    const recapTop = recap.getBoundingClientRect().top;
    const scrollTop = scroller.scrollTop;
    const scrollHeight = scroller.scrollHeight;
    await userEvent.click(startButton());
    await screen.findByRole('region', { name: 'Live call' });
    await waitFor(() => expect(connectCall).toBeDefined());
    connectCall?.();
    const endAgain = screen.getByRole('button', { name: 'End live call' });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Mute microphone' })).toBeEnabled(),
    );
    await expect(scroller.scrollHeight).toBe(scrollHeight);
    await expect(scroller.scrollTop).toBe(scrollTop);
    await expect(recap.getBoundingClientRect().top).toBeCloseTo(recapTop);
    await userEvent.click(endAgain);
    await waitFor(() => expect(endAgain).not.toBeInTheDocument());
    await expect(scroller.scrollTop).toBe(scrollTop);

    composer = within(screen.getByRole('region', { name: 'Conversation composer' }));
    await composer.findByRole('combobox', { name: 'Model: Chat model' });

    const record = () => composer.getByRole('button', { name: 'Record a voice note' });
    await waitFor(() => expect(record()).toBeEnabled());
    await userEvent.click(record());
    await composer.findByRole('button', { name: 'Stop recording' });
    const discard = composer.getByRole('button', { name: 'Discard voice note' });
    await expect(discard.querySelector('svg')?.getBoundingClientRect().width).toBe(16);
    await expect(discard.getBoundingClientRect().width).toBe(
      composer.getByRole('button', { name: 'Attach files' }).getBoundingClientRect().width,
    );
    await userEvent.click(discard);
    await expect(composer.queryByText('Voice note.webm')).not.toBeInTheDocument();
    await userEvent.click(record());
    const stop = await composer.findByRole('button', { name: 'Stop recording' });
    await expect(screen.getByRole('button', { name: 'Start live voice' })).toBeDisabled();
    await expect(await composer.findByText('0:01', {}, { timeout: 2_500 })).toBeVisible();
    const wave = stop.querySelector('canvas');
    if (!wave) throw new Error('Expected the recording waveform.');
    await expect(wave.getBoundingClientRect().left).toBeGreaterThanOrEqual(
      composer.getByRole('button', { name: 'Attach files' }).getBoundingClientRect().left,
    );
    await expect(getComputedStyle(wave).transform).toBe('none');
    if (!stop.parentElement) throw new Error('Expected the voice-note controls.');
    await expect(getComputedStyle(stop.parentElement).overflowX).toBe('clip');
    await expect(getComputedStyle(wave).opacity).toBe('1');
    await userEvent.click(stop);
    await expect(await composer.findByText('Voice note.webm')).toBeVisible();
    await userEvent.click(composer.getByRole('button', { name: 'Send message' }));
    await waitFor(() =>
      expect(submittedNote).toMatchObject({
        filename: 'Voice note.webm',
        mediaType: 'text/plain',
      }),
    );
    await waitFor(() => expect(composer.queryByText('Voice note.webm')).not.toBeInTheDocument(), {
      timeout: 5_000,
    });
  },
};
