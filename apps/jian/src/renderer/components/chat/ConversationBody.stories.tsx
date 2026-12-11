import type { GetConversationResponse } from '@jian/protocol';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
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
    agent: { name: 'Mira', avatar: null, role: 'developer' },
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
      { type: 'text', text: 'I will look for gardening guides.' },
      {
        type: 'tool-call',
        toolCallId: 'search',
        toolName: 'call_mcp_tool',
        input: { id: 'research:web_search', arguments: { query: 'Spring gardening' } },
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
    content: 'Here are the guides I found.',
    createdAt: savedAt,
  },
];

export const SavedActivity: StoryObj<typeof meta> = {
  args: { messages: historyRows(saved) },
  play: async ({ canvas }) => {
    const log = canvas.getByRole('log', { name: 'Conversation' });
    const transcript = within(log);
    const preamble = transcript.getByText('I will look for gardening guides.');
    const answer = transcript.getByText('Here are the guides I found.');
    await expect(
      preamble.compareDocumentPosition(answer) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await expect(
      transcript.queryByRole('button', { name: /Searched the web/ }),
    ).not.toBeInTheDocument();
    const report = transcript.getByRole('button', { name: 'Worked for 14s' });
    const gap = preamble.getBoundingClientRect().top - report.getBoundingClientRect().bottom;
    await expect(gap).toBeGreaterThanOrEqual(0);
    await expect(gap).toBeLessThanOrEqual(10);
    await userEvent.click(report);
    const details = within(transcript.getByRole('region', { name: 'Turn activity' }));
    await expect(transcript.getAllByRole('button', { name: /Searched the web/ })).toHaveLength(1);
    await userEvent.click(
      details.getByRole('button', { name: 'Searched the web for Spring gardening' }),
    );
    await waitFor(() =>
      expect(transcript.getByRole('link', { name: 'Spring guide' })).toBeVisible(),
    );
    await expect(
      transcript.queryByRole('link', { name: 'Invalid source' }),
    ).not.toBeInTheDocument();
    await waitForConversation(log);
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
    await userEvent.click(transcript.getByRole('button', { name: 'Worked for 14s' }));
    const details = within(transcript.getByRole('region', { name: 'Turn activity' }));
    await expect(transcript.getAllByText('Generated an image', { exact: true })).toHaveLength(1);
    await userEvent.click(details.getByRole('button', { name: 'Generated an image' }));
    await waitFor(() => expect(details.getByText('A garden in watercolor.')).toBeVisible());
    await expect(transcript.getAllByRole('img', { name: 'Generated by the agent' })).toHaveLength(
      1,
    );
    await expect(log).not.toHaveTextContent(generatedId);
    await expect(log.querySelector('pre')).not.toBeInTheDocument();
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
    await expect(transcript.getByText('Image generation failed.')).toBeVisible();
    await expect(transcript.getByText('Generating an image…')).toBeVisible();
    await expect(transcript.queryByText('Provider refused the request')).not.toBeInTheDocument();
    await expect(transcript.queryByRole('button')).not.toBeInTheDocument();
  },
};
