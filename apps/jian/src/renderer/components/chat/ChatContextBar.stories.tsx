import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, screen } from 'storybook/test';
import { ChatContextBar, type ChatProject } from './ChatContextBar';

import { Composer } from './Composer';

function Example({ saved = false, remote = false }: { saved?: boolean; remote?: boolean }) {
  const [draft, setDraft] = useState('');
  const [project, setProject] = useState<ChatProject | undefined>(
    saved ? { kind: 'github', repository: 'studio/field-notes' } : undefined,
  );
  return (
    <div className="flex min-h-[32rem] flex-col justify-end bg-canvas p-6 text-ink">
      <div className="mx-auto flex w-full max-w-2xl flex-col gap-2">
        <ChatContextBar
          gateway={{ name: remote ? 'Studio server' : 'This device', local: !remote }}
          saved={saved}
          project={project}
          onProject={setProject}
          onPickFolder={!remote ? async () => '/home/basil/Projects/Field Notes' : undefined}
          onRepositoryOpen={() => {}}
          repositories={{
            connected: true,
            items: [
              { name: 'studio/field-notes', private: true },
              { name: 'studio/design-system', private: false },
            ],
          }}
        />
        <Composer
          agentName="Basil"
          value={draft}
          canSend
          working={false}
          canStop={false}
          onChange={setDraft}
          onSend={() => {}}
          onStop={() => {}}
        />
      </div>
    </div>
  );
}

const meta = {
  title: 'Components/Chat context',
  component: Example,
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof Example>;
export default meta;
type Story = StoryObj<typeof meta>;

export const SelectProject: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Project: No project' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Choose a folder…' }));
    const selected = await canvas.findByRole('button', { name: 'Project: Field Notes' });
    await userEvent.click(selected);
    await userEvent.click(await screen.findByRole('button', { name: 'GitHub repositories' }));
    await userEvent.type(await screen.findByRole('searchbox'), 'field');
    await expect(
      screen.queryByRole('button', { name: 'studio/design-system' }),
    ).not.toBeInTheDocument();
    await userEvent.click(await screen.findByRole('button', { name: /studio\/field-notes/ }));
    await expect(canvas.getByRole('button', { name: 'Project: studio/field-notes' })).toBeVisible();
  },
};
export const RemoteContext: Story = {
  args: { remote: true },
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByTitle('Gateway: Studio server')).toBeVisible();
    await expect(canvas.queryByRole('button', { name: /Gateway/ })).not.toBeInTheDocument();
    await userEvent.click(canvas.getByRole('button', { name: 'Project: No project' }));
    await expect(await screen.findByRole('button', { name: 'Choose a folder…' })).toBeDisabled();
  },
};
export const SavedChat: Story = { args: { saved: true } };
export const ComposerContext: Story = {};
