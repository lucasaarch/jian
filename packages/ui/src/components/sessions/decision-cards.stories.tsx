import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { QuestionCard } from './decision-cards';

const meta = { title: 'ChatHistory/Question' } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

function QuestionPreview() {
  const [answer, setAnswer] = useState<string>();

  return (
    <main className="mx-auto grid max-w-3xl p-8">
      <QuestionCard
        question={{
          id: 'question-design-review',
          prompt:
            'Antes de continuar, confirme como devo tratar estas alterações locais. ' +
            'A correção do romaneio está pronta; as outras mudanças registram operações de impressão.',
          choices: [
            'Sincronizar e publicar as três alterações',
            'Publicar somente a correção do romaneio',
            'Sincronizar sem publicar ainda',
          ],
          recommended: 'Sincronizar e publicar as três alterações',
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
