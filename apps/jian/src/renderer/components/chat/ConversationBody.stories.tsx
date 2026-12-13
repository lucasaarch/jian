import type { GetConversationResponse } from '@jian/protocol';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, fireEvent, screen, userEvent, waitFor, within } from 'storybook/test';
import { historyRows } from '../../lib/chat/messages';
import { turnRows } from '../../lib/chat/turnRows';
import { ConversationBody } from './ConversationBody';

const meta = {
  title: 'Components/Conversation Body',
  component: ConversationBody,
  parameters: { layout: 'fullscreen' },
  decorators: [
    (Story) => (
      <div className="flex h-dvh bg-canvas text-ink">
        <Story />
      </div>
    ),
  ],
  args: {
    gatewayId: 'conversation-fixture',
    agent: { name: 'Mira', avatar: null },
    inConversation: true,
    loading: false,
    activityStatus: '',
    historyError: null,
    footerHeight: 0,
    onRetry: () => {},
    setScroller: () => {},
    setContent: () => {},
  },
} satisfies Meta<typeof ConversationBody>;

export default meta;

async function waitForConversation(log: HTMLElement) {
  await waitFor(() => expect(log.closest('.under-toolbar')).toHaveStyle({ opacity: '1' }));
}

const savedAt = '2026-09-02T10:00:14.000Z';
const searchPreamble = 'I will look for gardening guides.';
const searchAnswer = 'Here are the guides I found.';
const saved: GetConversationResponse = [
  {
    id: 'prompt',
    role: 'user',
    content: 'Find spring gardening guides.',
    createdAt: '2026-09-02T10:00:00.000Z',
  },
  {
    id: 'preamble',
    role: 'assistant',
    content: [
      { type: 'text', text: searchPreamble },
      {
        type: 'tool-call',
        toolCallId: 'search',
        toolName: 'call_mcp_tool',
        input: { id: 'research:web_search', arguments: { query: 'Spring gardening' } },
      },
      {
        type: 'tool-call',
        toolCallId: 'follow-up',
        toolName: 'web_search',
        input: { query: 'Growing herbs' },
      },
    ],
    createdAt: savedAt,
  },
  {
    id: 'result',
    role: 'tool',
    content: [
      {
        type: 'tool-result',
        toolCallId: 'search',
        toolName: 'call_mcp_tool',
        output: {
          data: {
            results: [
              { title: 'Spring guide', url: 'https://example.com/spring' },
              { title: 'Invalid source', url: 'javascript:void(0)' },
            ],
          },
        },
      },
    ],
    createdAt: savedAt,
  },
  {
    id: 'answer',
    role: 'assistant',
    content: searchAnswer,
    createdAt: savedAt,
  },
];

const withFollowUp: GetConversationResponse = [
  ...saved,
  {
    id: 'thanks',
    role: 'user',
    content: 'Thank you!',
    createdAt: '2026-09-02T10:01:00.000Z',
  },
  {
    id: 'reply',
    role: 'assistant',
    content: 'You’re welcome.',
    createdAt: '2026-09-02T10:01:05.000Z',
  },
];

export const SavedActivity: StoryObj<typeof meta> = {
  args: { messages: historyRows(withFollowUp) },
  play: async ({ canvas }) => {
    const log = canvas.getByRole('log', { name: 'Conversation' });
    const transcript = within(log);
    const preamble = transcript.getByText('I will look for gardening guides.');
    const answer = transcript.getByText('Here are the guides I found.');
    await expect(transcript.getByText('You’re welcome.')).toBeInTheDocument();
    await expect(transcript.getAllByText(/^Worked for/)).toHaveLength(1);
    await expect(
      preamble.compareDocumentPosition(answer) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await expect(
      transcript.queryByRole('button', { name: /Searched the web/ }),
    ).not.toBeInTheDocument();
    const report = transcript.getByRole('button', { name: 'Worked for 14s' });
    await expect(
      preamble.compareDocumentPosition(report) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    const gap = answer.getBoundingClientRect().top - report.getBoundingClientRect().bottom;
    await expect(gap).toBeGreaterThanOrEqual(0);
    await expect(gap).toBeLessThanOrEqual(10);
    await userEvent.click(report);
    const region = transcript.getByRole('region', { name: 'Turn activity' });
    const details = within(region);
    const group = details.getByRole('button', { name: 'Searched the web' });
    await userEvent.click(group);
    const search = details.getByRole('button', { name: 'Searched the web for Spring gardening' });
    await userEvent.click(search);
    const source = transcript.getByRole('link', { name: 'Spring guide' });
    await waitFor(() => expect(source).toBeVisible());
    await expect(
      transcript.queryByRole('link', { name: 'Invalid source' }),
    ).not.toBeInTheDocument();
    await userEvent.click(search);
    await waitFor(() => expect(source).not.toBeInTheDocument());
    await userEvent.click(group);
    await waitFor(() => expect(search).not.toBeInTheDocument());
    await userEvent.click(report);
    await waitFor(() => expect(region).not.toBeInTheDocument());
    await waitForConversation(log);
  },
};

export const ActivityHandoff: StoryObj<typeof meta> = {
  args: { messages: [] },
  render: function ActivityHandoff(args) {
    const [phase, setPhase] = useState<'running' | 'finished' | 'saved'>('running');
    const messages =
      phase === 'saved'
        ? historyRows(saved)
        : turnRows({
            id: 'live-search',
            text: searchPreamble + searchAnswer,
            live: true,
            calls: [
              {
                id: 'search',
                name: 'web_search',
                query: 'Spring gardening',
                offset: searchPreamble.length,
                result: phase === 'finished' ? { output: {}, failed: false } : undefined,
              },
            ],
          });
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <button type="button" onClick={() => setPhase('finished')}>
          Finish tool
        </button>
        <button type="button" onClick={() => setPhase('saved')}>
          Save reply
        </button>
        <ConversationBody {...args} messages={messages} />
      </div>
    );
  },
  play: async ({ canvas }) => {
    const log = canvas.getByRole('log', { name: 'Conversation' });
    await waitForConversation(log);
    const transcript = within(log);
    const measurements = (row: HTMLElement) => {
      const bounds = row.getBoundingClientRect();
      return {
        height: bounds.height,
        before: bounds.top - transcript.getByText(searchPreamble).getBoundingClientRect().bottom,
        after: transcript.getByText(searchAnswer).getBoundingClientRect().top - bounds.bottom,
      };
    };
    const running = measurements(transcript.getByRole('status'));
    await userEvent.click(canvas.getByRole('button', { name: 'Finish tool' }));
    await expect(
      measurements(
        transcript.getByRole('button', { name: 'Searched the web for Spring gardening' }),
      ),
    ).toEqual(running);
    await userEvent.click(canvas.getByRole('button', { name: 'Save reply' }));
    await expect(measurements(transcript.getByRole('button', { name: 'Worked for 14s' }))).toEqual(
      running,
    );
  },
};

export const SavedMarkdown: StoryObj<typeof meta> = {
  args: {
    messages: historyRows([
      {
        id: 'markdown-prompt',
        role: 'user',
        content: '**Keep my message literal**',
        createdAt: savedAt,
      },
      {
        id: 'markdown-reply',
        role: 'assistant',
        createdAt: savedAt,
        content: [
          '# A garden plan',
          '',
          'Start with **seeds** &amp; *soil*.',
          '',
          '- Water daily',
          '- Check the light',
          '',
          '| Plant | Light |',
          '|---|---|',
          '| Basil | Full sun |',
          '',
          '```js',
          'const water = true;',
          '```',
          '',
          '[Plant guide](https://example.com/guide) [Unsafe link](javascript:void%280%29)',
          '',
          '![Remote image](https://example.com/garden.png)',
          '',
          '<img src="https://example.com/raw.png" alt="Raw image">',
        ].join('\n'),
      },
    ]),
  },
  play: async ({ canvas }) => {
    const log = canvas.getByRole('log', { name: 'Conversation' });
    const transcript = within(log);
    await expect(transcript.getByRole('heading', { name: 'A garden plan' })).toBeInTheDocument();
    const emphasis = transcript.getByText('seeds', { selector: 'strong' });
    await expect(emphasis).toBeInTheDocument();
    await expect(transcript.getByText('soil', { selector: 'em' })).toBeInTheDocument();
    await expect(emphasis.parentElement).toHaveTextContent('Start with seeds & soil.');
    await expect(transcript.getAllByRole('listitem')).toHaveLength(2);
    await expect(transcript.getByRole('cell', { name: 'Full sun' })).toBeInTheDocument();
    await expect(
      transcript.getByText('const water = true;', { selector: 'pre code' }),
    ).toBeInTheDocument();
    await expect(transcript.getByRole('link', { name: 'Plant guide' })).toHaveAttribute(
      'href',
      'https://example.com/guide',
    );
    await expect(transcript.getByText('Unsafe link')).toBeInTheDocument();
    await expect(transcript.queryByRole('link', { name: 'Unsafe link' })).not.toBeInTheDocument();
    await expect(
      transcript.queryByRole('img', { name: /Raw image|Remote image/ }),
    ).not.toBeInTheDocument();
    await expect(transcript.getByText('**Keep my message literal**')).toBeInTheDocument();
    await waitForConversation(log);
  },
};

const generatedId = 'f9cebabc-c1b4-4887-a582-47108b09898b';

export const GeneratedImage: StoryObj<typeof meta> = {
  args: {
    messages: historyRows([
      {
        id: 'request',
        role: 'user',
        content: 'Paint a garden in watercolor.',
        createdAt: '2026-09-02T10:00:00.000Z',
      },
      {
        id: 'call',
        role: 'assistant',
        createdAt: savedAt,
        content: [
          {
            type: 'tool-call',
            toolCallId: 'art',
            toolName: 'generate_image',
            input: { prompt: 'A garden in watercolor.' },
          },
        ],
      },
      {
        id: 'image',
        role: 'tool',
        createdAt: savedAt,
        content: [
          {
            type: 'tool-result',
            toolCallId: 'art',
            toolName: 'generate_image',
            output: {
              imageId: generatedId,
              message: 'The generated image is attached to the conversation.',
            },
          },
          {
            type: 'tool-result',
            toolCallId: 'art',
            toolName: 'generate_image',
            output: { imageId: generatedId },
          },
        ],
      },
    ]),
  },
  play: async ({ canvas }) => {
    const log = canvas.getByRole('log', { name: 'Conversation' });
    await waitForConversation(log);
    const transcript = within(log);
    const generated = transcript.getByRole('img', { name: 'Generated by the agent' });
    await expect(generated).toBeVisible();
    await expect(generated).toHaveAttribute(
      'src',
      `jian://app/gateways/conversation-fixture/v1/media/images/${generatedId}`,
    );
    await expect(
      transcript.queryByRole('button', { name: 'Generated an image' }),
    ).not.toBeInTheDocument();
    const summary = transcript.getByRole('button', { name: 'Worked for 14s' });
    await userEvent.click(summary);
    const region = transcript.getByRole('region', { name: 'Turn activity' });
    const details = within(region);
    await expect(transcript.getAllByText('Generated an image', { exact: true })).toHaveLength(1);
    await userEvent.click(details.getByRole('button', { name: 'Generated an image' }));
    await waitFor(() => expect(details.getByText('A garden in watercolor.')).toBeVisible());
    await expect(transcript.getAllByRole('img', { name: 'Generated by the agent' })).toHaveLength(
      1,
    );
    await expect(log).not.toHaveTextContent(generatedId);
    await expect(log.querySelector('pre')).not.toBeInTheDocument();
    await userEvent.click(summary);
    await waitFor(() => expect(region).not.toBeInTheDocument());
    await expect(generated).toBeVisible();
  },
};

function fixtureWave() {
  const samples = 24_000 * 4;
  const bytes = new ArrayBuffer(44 + samples * 2);
  const view = new DataView(bytes);
  const tag = (at: number, value: string) => {
    for (const [index, letter] of [...value].entries())
      view.setUint8(at + index, letter.charCodeAt(0));
  };
  tag(0, 'RIFF');
  view.setUint32(4, bytes.byteLength - 8, true);
  tag(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 24_000, true);
  view.setUint32(28, 48_000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  tag(36, 'data');
  view.setUint32(40, samples * 2, true);
  for (let sample = samples / 2; sample < samples; sample++) {
    // Keep the fixture well below Nyquist so different audio resamplers preserve its peaks.
    view.setInt16(
      44 + sample * 2,
      Math.round(4000 * Math.sin((2 * Math.PI * 440 * sample) / 24_000)),
      true,
    );
  }
  return bytes;
}

export const VoiceReply: StoryObj<typeof meta> = {
  beforeEach: () => {
    const fetch = window.fetch;
    window.fetch = async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.endsWith(`/v1/media/audio/${generatedId}`)) {
        return new Response(fixtureWave(), { headers: { 'content-type': 'audio/wav' } });
      }
      if (url.startsWith('blob:')) throw new TypeError('Blob fetch blocked by connect-src');
      return fetch(input, init);
    };
    return () => {
      window.fetch = fetch;
    };
  },
  args: {
    messages: historyRows([
      {
        id: 'voice-request',
        role: 'user',
        content: 'Send a voice reply.',
        createdAt: '2026-09-02T10:00:00.000Z',
      },
      {
        id: 'voice-call',
        role: 'assistant',
        content: [
          {
            type: 'tool-call',
            toolName: 'generate_speech',
            toolCallId: 'voice',
            input: { text: 'Hello from the garden.' },
          },
        ],
        createdAt: savedAt,
      },
      {
        id: 'voice-result',
        role: 'tool',
        content: [
          {
            type: 'tool-result',
            toolName: 'generate_speech',
            toolCallId: 'voice',
            output: { audioId: generatedId },
          },
        ],
        createdAt: savedAt,
      },
    ]),
  },
  play: async ({ canvas }) => {
    const log = canvas.getByRole('log', { name: 'Conversation' });
    await waitForConversation(log);
    const transcript = within(log);
    const player = await transcript.findByRole('button', { name: 'Play voice reply' });
    const seek = await transcript.findByRole('slider', { name: 'Position in voice reply' });
    await waitFor(() => expect(seek).toHaveAttribute('max', '4'));
    await waitFor(() => {
      expect(log.querySelector('.audio-bars.rest span:first-child')).toHaveAttribute(
        'style',
        'height: 8%;',
      );
      const bars = [...log.querySelectorAll<HTMLElement>('.audio-bars.rest span')];
      const tail = bars.slice(-5).map((bar) => Number.parseFloat(bar.style.height));
      expect(Math.min(...tail)).toBeGreaterThan(90);
    });
    await expect(transcript.getByText('0:00 / 0:04')).toBeVisible();
    const audio = log.querySelector('audio');
    if (!audio) throw new Error('Expected a media element.');
    fireEvent.input(seek, { target: { value: '3' } });
    await expect(audio.currentTime).toBeCloseTo(3);
    fireEvent.input(seek, { target: { value: '1' } });
    await expect(audio.currentTime).toBeCloseTo(1);
    await userEvent.click(player);
    await userEvent.click(await transcript.findByRole('button', { name: 'Pause voice reply' }));
    await expect(transcript.getByRole('button', { name: 'Play voice reply' })).toBeVisible();
    await expect(audio.paused).toBe(true);
    await expect(transcript.queryByText('AI-generated voice reply')).not.toBeInTheDocument();
    await expect(
      screen.queryByRole('menuitem', { name: 'Download audio' }),
    ).not.toBeInTheDocument();
    const actions = transcript.getByRole('button', { name: 'Voice reply actions' });
    await userEvent.hover(player);
    await userEvent.click(actions);
    const download = await screen.findByRole('menuitem', { name: 'Download audio' });
    await expect(download).toHaveAttribute('download', 'voice-reply.wav');
    await expect(download.getAttribute('href')).toMatch(/^blob:/);
    await userEvent.keyboard('{Escape}');

    const disclosure = transcript.getByRole('button', { name: 'Transcript' });
    await userEvent.click(disclosure);
    await expect(disclosure).toHaveAttribute('aria-expanded', 'true');
    await waitFor(() => expect(transcript.getByText('Hello from the garden.')).toBeVisible());
    await userEvent.click(disclosure);
    await expect(disclosure).toHaveAttribute('aria-expanded', 'false');
    await waitFor(() =>
      expect(transcript.queryByText('Hello from the garden.')).not.toBeInTheDocument(),
    );
  },
};

export const ImageGenerationProgress: StoryObj<typeof meta> = {
  args: {
    messages: turnRows({
      id: 'live-art',
      text: '',
      live: true,
      calls: [
        {
          id: 'failed-art',
          name: 'generate_image',
          offset: 0,
          result: { failed: true, output: { error: 'Provider refused the request' } },
        },
        { id: 'retry-art', name: 'generate_image', offset: 0 },
      ],
    }),
  },
  play: async ({ canvas }) => {
    const log = canvas.getByRole('log', { name: 'Conversation' });
    await waitForConversation(log);
    const transcript = within(log);
    await expect(transcript.getByText('Generating an image…')).toBeVisible();
    await expect(transcript.queryByText('Provider refused the request')).not.toBeInTheDocument();
    await expect(transcript.queryByRole('button')).not.toBeInTheDocument();
  },
};
