import type { Meta, StoryObj } from '@storybook/react-vite';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { expect, fireEvent, screen, waitFor, within } from 'storybook/test';
import { refreshConversation } from '../../queries/conversations';
import { useGatewaysStore } from '../../stores/gatewaysStore';
import { useShellStore } from '../../stores/shellStore';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { WorkspaceShell } from '../workspace/WorkspaceShell';

const agent = { id: 'voice-agent', name: 'Mira', avatar: null };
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
let recordedAudio = false;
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
    // Stop only after Chromium has encoded audio, regardless of the recording timer UI.
    const Recorder = window.MediaRecorder;
    window.MediaRecorder = class extends Recorder {
      override start(timeslice?: number) {
        recordedAudio = false;
        this.addEventListener('dataavailable', ({ data }) => {
          if (data.size && this.state === 'recording') recordedAudio = true;
        });
        super.start(timeslice);
      }
    };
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
        case `${agentPath}/conversations/${recordedConversation}/control`:
        case `/agents/${otherAgent.id}/conversations/${otherThread.id}/control`:
          return Response.json({
            protection: 'auto',
            objective: null,
            runId: null,
            requests: [],
            workers: [],
            steering: [],
          });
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
      window.fetch = fetchOriginal;
      media.getUserMedia = getOriginal;
      window.MediaRecorder = Recorder;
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
      screen.findByRole('textbox', { name: `Message ${name}` }, { timeout: 5000 });
    await findComposer('Mira');
    await waitFor(() => expect(startButton(), 'Start in Mira’s chat').toBeEnabled(), {
      timeout: 3_000,
    });
    const start = startButton();
    let composer = within(screen.getByRole('region', { name: 'Conversation composer' }));
    const microphone = composer.getByRole('button', { name: 'Record a voice note' });
    const attachment = composer.getByRole('button', { name: 'Attach files' });
    await userEvent.click(start);

    const hudElement = await screen.findByRole('region', { name: 'Live call' });
    const hud = within(hudElement);
    const end = hud.getByRole('button', { name: 'End live call' });
    await expect(hud.getByRole('button', { name: 'Mute microphone' })).toBeDisabled();
    await waitFor(() => expect(connectCall).toBeDefined(), { timeout: 5_000 });
    connectCall?.();
    await waitFor(() => expect(uploadedAudio).toBeGreaterThan(0), { timeout: 3000 });
    await expect(microphone).toBeDisabled();
    await userEvent.click(hud.getByRole('button', { name: 'Mute microphone' }));
    await expect(callTrack?.enabled).toBe(false);
    const sentWhileMuted = uploadedAudio;
    await new Promise((resolve) => setTimeout(resolve, 300));
    await expect(uploadedAudio).toBe(sentWhileMuted);
    finishLiveWork?.();
    const files = composer.getByLabelText('Files to attach');
    await waitFor(() => expect(attachment).toBeEnabled());
    await userEvent.upload(
      files,
      new File([new Uint8Array([137, 80, 78, 71])], 'fixture.png', { type: 'image/png' }),
    );
    fireEvent.change(composer.getByRole('textbox', { name: 'Message Mira' }), {
      target: { value: 'Describe this screenshot.' },
    });
    const send = composer.getByRole('button', { name: 'Send message' });
    await waitFor(() => expect(send).toBeEnabled());
    await userEvent.click(send);
    await waitFor(() => expect(submittedLiveMessage).toBeDefined(), { timeout: 5_000 });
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
    await userEvent.click(settings);
    await findSettings();
    await expect(screen.getByRole('button', { name: 'End live call' })).toBe(end);
    await userEvent.click(hud.getByRole('button', { name: 'Unmute microphone' }));
    await expect(callTrack?.enabled).toBe(true);
    await waitFor(() => expect(uploadedAudio).toBeGreaterThan(sentWhileMuted), { timeout: 5_000 });

    // Keep the call active across navigation without queuing real-time PCM
    // while a busy browser renders the other workspace.
    await userEvent.click(hud.getByRole('button', { name: 'Mute microphone' }));
    const goToAgents = () => userEvent.click(rail.getByRole('button', { name: 'Agents' }));
    await goToAgents();
    await findComposer('Mira');
    const sidebar = within(await screen.findByRole('complementary', { name: 'Sidebar' }));
    await userEvent.click(await sidebar.findByRole('button', { name: 'Basil' }));
    await findComposer('Basil');
    await userEvent.click(await sidebar.findByText(otherThread.title));
    await expect(
      await screen.findByRole('button', { name: 'Another live call is active' }),
    ).toBeDisabled();
    await expect(callsStarted).toBe(1);
    await expect(hud.getByRole('button', { name: 'Unmute microphone' })).toBeVisible();

    await userEvent.click(settings);
    await findSettings();
    await userEvent.click(end);
    await waitFor(() => expect(hudElement).not.toBeInTheDocument());
    await expect(screen.getByRole('heading', { name: 'General' })).toBeInTheDocument();
    await goToAgents();
    await findComposer('Basil');
    await waitFor(() => expect(startButton(), 'Start in Basil’s chat after hang-up').toBeEnabled());
    await userEvent.click(await sidebar.findByRole('button', { name: 'Mira' }));
    await userEvent.click(await sidebar.findByText('Saved call'));
    const recap = await screen.findByRole('article', { name: 'Call ended' });
    await within(recap).findByRole('status');
    await finishSummary?.();
    await waitFor(() => expect(within(recap).queryByRole('status')).not.toBeInTheDocument());
    await expect(recap).toBeInTheDocument();

    await waitFor(() => expect(startButton()).toBeEnabled());
    await userEvent.click(startButton());
    await screen.findByRole('region', { name: 'Live call' });
    await waitFor(() => expect(connectCall).toBeDefined(), { timeout: 5_000 });
    connectCall?.();
    const endAgain = screen.getByRole('button', { name: 'End live call' });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Mute microphone' })).toBeEnabled(),
    );
    await userEvent.click(endAgain);
    await waitFor(() => expect(endAgain).not.toBeInTheDocument());

    composer = within(screen.getByRole('region', { name: 'Conversation composer' }));
    await composer.findByRole('button', { name: /^Model settings: Chat model/ });

    const record = () => composer.getByRole('button', { name: 'Record a voice note' });
    await waitFor(() => expect(record()).toBeEnabled());
    await userEvent.click(record());
    await composer.findByRole('button', { name: 'Stop recording' });
    const discard = composer.getByRole('button', { name: 'Discard voice note' });
    await userEvent.click(discard);
    await userEvent.click(record());
    const stop = await composer.findByRole('button', { name: 'Stop recording' });
    await expect(screen.getByRole('button', { name: 'Start live voice' })).toBeDisabled();
    await waitFor(() => expect(recordedAudio).toBe(true), { timeout: 5000 });
    await userEvent.click(stop);
    await waitFor(() =>
      expect(composer.getByRole('button', { name: 'Send message' })).toBeEnabled(),
    );
    await userEvent.click(composer.getByRole('button', { name: 'Send message' }));
    await waitFor(() =>
      expect(submittedNote).toMatchObject({
        filename: 'Voice note.webm',
        mediaType: 'audio/webm',
        transcript: 'A recorded note.',
      }),
    );
    await waitFor(() => expect(record()).toBeEnabled(), { timeout: 5000 });
  },
};
