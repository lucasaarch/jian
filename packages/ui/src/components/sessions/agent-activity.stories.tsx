import type { Meta, StoryObj } from '@storybook/react-vite';
import { useReducedMotion } from 'motion/react';
import { useEffect, useLayoutEffect, useState } from 'react';
import { defaultBot, encodeBot } from '../../lib/bot/descriptor';
import { CurrentActivity, RowContext, RowView } from './conversation/row';
import type { Row } from './conversation/rows';
import { ConversationContext, createConversationStore } from './conversation/store';

const agent = { name: 'Alicia', avatar: encodeBot({ ...defaultBot, color: 'rose' }) };
const at = new Date(0).toISOString();
const messages = [
  'Can you check the sign-in form?',
  'I found where the form validates the email.',
  'I’ll check the empty field case too.',
  'The form now explains what’s missing.',
];
const frames = [
  { count: 1 },
  { count: 1, tool: 'spawn_subagent' },
  { count: 1, tool: 'read_file', input: { path: 'src/views/SignIn.tsx' } },
  { count: 2, tool: 'edit_file', input: { path: 'src/views/SignIn.tsx' } },
  { count: 3, tool: 'run_command' },
  { count: 3, text: messages[3] },
  { count: 4, done: true },
] satisfies Array<{
  count: number;
  tool?: string;
  input?: object;
  text?: string | undefined;
  done?: boolean;
}>;
const modes = ['Thinking', 'Delegating', 'Reading', 'Editing', 'Running', 'Writing', 'Done'];
type Props = { stage: string; narrow: boolean };

function Preview({ stage, narrow }: Props) {
  const [store] = useState(() => createConversationStore());
  const [started] = useState(() => new Date(Date.now() - 7000).toISOString());
  const [index, setIndex] = useState(0);
  const calm = useReducedMotion();
  useEffect(() => {
    if (stage !== 'Automatic' || calm) return;
    const timer = setInterval(() => setIndex((i) => (i + 1) % frames.length), 2800);
    return () => clearInterval(timer);
  }, [stage, calm]);
  const frame = frames[stage === 'Automatic' ? index : modes.indexOf(stage)] ?? { count: 1 };
  const { tool, input, text, count, done } = frame;
  useLayoutEffect(() => {
    store.setState({
      live: done
        ? undefined
        : {
            runId: 'demo',
            progress: {
              phase: tool ? 'tool' : text ? 'writing' : 'thinking',
              text: text ?? '',
              steps: 0,
              updatedAt: at,
              ...(tool ? { tool } : {}),
            },
          },
    });
  }, [store, done, tool, text]);
  const rows: Row[] = messages.slice(0, count).map((content, i) => {
    const message = {
      id: String(i),
      runId: 'demo',
      profileId: 'agent',
      sessionId: 'demo',
      role: i === 0 ? ('user' as const) : ('assistant' as const),
      content,
      createdAt: at,
    };
    return {
      kind: 'message',
      key: message.id,
      message,
      lastMessage: message,
      crewBefore: [],
      fresh: true,
    };
  });
  if (!done)
    rows.push({
      kind: 'live',
      key: 'live',
      side: 'self',
      status: 'running',
      createdAt: at,
      runId: 'demo',
      crew:
        tool === 'spawn_subagent'
          ? [
              {
                runId: 'review',
                parentRunId: 'demo',
                sessionId: 'child',
                name: 'Review sign-in validation',
                role: 'execute',
                status: 'running',
                input: 'Check the sign-in form.',
                tier: 'deep',
                tierBy: 'jev',
                modelSelection: { providerId: 'provider', modelId: 'gpt-6-3-astra' },
                createdAt: started,
                updatedAt: started,
              },
            ]
          : [],
      steps: tool
        ? [
            {
              toolCallId: 'current',
              toolName: tool,
              status: 'running',
              startedAt: at,
              ...(input ? { input: JSON.stringify(input) } : {}),
            },
          ]
        : [],
    });
  return (
    <ConversationContext.Provider value={store}>
      <RowContext.Provider
        value={{
          opened: true,
          agent,
          agents: [{ id: 'agent', ...agent }],
          profileId: 'agent',
          group: false,
          decide: () => {},
          answer: () => {},
        }}
      >
        <main
          className={
            'mx-auto flex min-h-96 flex-col justify-end px-5 pt-6 ' +
            (narrow ? 'max-w-sm' : 'max-w-2xl')
          }
        >
          {rows.map((row) => (
            <RowView key={row.key} row={row} />
          ))}
          <CurrentActivity rows={rows} />
        </main>
      </RowContext.Provider>
    </ConversationContext.Provider>
  );
}
const meta = {
  title: 'ChatHistory/Agent Activity',
  component: Preview,
  args: { stage: 'Automatic', narrow: false },
  argTypes: { stage: { control: 'select', options: ['Automatic', ...modes] } },
} satisfies Meta<typeof Preview>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Conversation: Story = {};
export const ReadingOnPhone: Story = { args: { stage: 'Reading', narrow: true } };
export const Writing: Story = { args: { stage: 'Writing' } };
export const Delegating: Story = { args: { stage: 'Delegating' } };
