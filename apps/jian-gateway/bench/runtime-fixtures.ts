import type { ChatMessage, LlmEvent } from '#gateway/core/llm/ports.js';

export const runtimeScenarios = ['long-chat', 'multi-tool', 'large-tool-result'] as const;
export type RuntimeScenario = (typeof runtimeScenarios)[number];

const system: ChatMessage = { role: 'system', content: 'You are Ada, the owner’s assistant.' };
const decision: ChatMessage[] = [
  { role: 'user', content: 'Use the blue cover.' },
  { role: 'assistant', content: 'Decision: blue cover.' },
];
const longHistory: ChatMessage[][] = [
  ...Array.from({ length: 25 }, (_, index): ChatMessage[] => [
    { role: 'user', content: `Review note ${index}. ${'Background for the draft. '.repeat(40)}` },
    { role: 'assistant', content: 'Reviewed.' },
  ]),
  decision,
];

export function runtimeFixture(scenario: RuntimeScenario) {
  switch (scenario) {
    case 'long-chat':
      return {
        messages: [
          system,
          ...longHistory.flat(),
          { role: 'user', content: 'Which cover?' },
        ] satisfies ChatMessage[],
        historyRunLengths: longHistory.map((run) => run.length),
        expected: 'Decision retained',
      };
    case 'multi-tool':
      return {
        messages: [
          system,
          { role: 'user', content: 'Count characters in two labels.' },
        ] satisfies ChatMessage[],
        expected: 'Both labels counted',
      };
    case 'large-tool-result':
      return {
        messages: [
          system,
          { role: 'user', content: 'How many rows match?' },
          {
            role: 'assistant',
            content: [{ type: 'tool-call', toolName: 'read_rows', toolCallId: 'rows', input: {} }],
          },
          {
            role: 'tool',
            content: [
              {
                type: 'tool-result',
                toolName: 'read_rows',
                toolCallId: 'rows',
                output: Array.from({ length: 1_000 }, (_, index) => ({
                  label: `PRIVATE_FIXTURE_ROW_${index}`,
                  matches: index < 25,
                })),
              },
            ],
          },
        ] satisfies ChatMessage[],
        expected: '25 matching rows',
      };
  }
}

export function fixtureEvents(scenario: RuntimeScenario, messages: ChatMessage[]): LlmEvent[] {
  const parts = messages.flatMap(({ content }) => (typeof content === 'string' ? [] : content));
  const matches = parts.filter(
    (part): part is Extract<typeof part, { type: 'tool-result' }> => part.type === 'tool-result',
  );
  if (scenario === 'multi-tool' && matches.length < 2) {
    return [
      {
        type: 'tool-call',
        toolName: 'text_length',
        toolCallId: `count-${matches.length}`,
        input: { text: ['blue', 'green'][matches.length] },
      },
      { type: 'finish', reason: 'tool-calls' },
    ];
  }
  let text = 'Both labels counted';
  if (scenario === 'long-chat') {
    text = messages.some(({ content }) => content === 'Decision: blue cover.')
      ? 'Decision retained'
      : 'Decision unavailable';
  }
  if (scenario === 'large-tool-result') {
    const result = matches[0]?.output;
    text = `${Array.isArray(result) ? result.filter((row) => row.matches).length : 0} matching rows`;
  }
  return [
    { type: 'text-delta', text },
    { type: 'finish', reason: 'stop' },
  ];
}
