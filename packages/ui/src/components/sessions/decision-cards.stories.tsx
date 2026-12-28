import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { QuestionBubble } from './decision-cards';

const meta = { title: 'ChatHistory/Question' } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

function QuestionPreview() {
  const [answer, setAnswer] = useState<string>();

  return (
    <main className="chat-line theirs mx-auto max-w-3xl p-5">
      <QuestionBubble
        question={{
          id: 'question-design-review',
          prompt: 'Which changes should I publish?',
          choices: ['Only the sign-in fix', 'All three changes', 'Save the changes for later'],
          recommended: 'Only the sign-in fix',
          askedAt: new Date(0).toISOString(),
          ...(answer
            ? { answer, answeredAt: new Date(0).toISOString(), answeredBy: 'owner' as const }
            : {}),
        }}
        onAnswer={setAnswer}
      />
    </main>
  );
}

export const Pending: Story = { render: () => <QuestionPreview /> };
