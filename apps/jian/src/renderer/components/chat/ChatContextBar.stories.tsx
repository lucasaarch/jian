import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, screen, waitFor, within } from 'storybook/test';
import { ChatContextBar, type ChatSources } from './ChatContextBar';
import { Composer } from './Composer';

function Example({
  saved = false,
  remote = false,
  connected = true,
}: {
  saved?: boolean;
  remote?: boolean;
  connected?: boolean;
}) {
  const [draft, setDraft] = useState('');
  const [sources, setSources] = useState<ChatSources | undefined>(
    saved
      ? { kind: 'repositories', repositories: ['studio/field-notes', 'studio/design-system'] }
      : undefined,
  );
  return (
    <div className="flex min-h-[32rem] flex-col justify-end bg-canvas p-6 text-ink">
      <div className="mx-auto flex w-full max-w-2xl flex-col gap-2">
        <ChatContextBar
          saved={saved}
          sources={sources}
          onSources={setSources}
          onPickFolders={
            !remote
              ? async () => ['/home/basil/Projects/Field Notes', '/home/basil/Projects/Handbook']
              : undefined
          }
          repositories={{
            connected,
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

export const SelectSources: Story = {
  play: async ({ canvas, userEvent }) => {
    const trigger = canvas.getByRole('button', { name: 'Sources: Add folders or repositories' });
    await expect(canvas.queryByText('This device')).not.toBeInTheDocument();
    await userEvent.click(trigger);
    await userEvent.click(await screen.findByRole('button', { name: 'Choose folders…' }));
    await userEvent.click(await canvas.findByRole('button', { name: 'Sources: Field Notes + 1' }));
    await userEvent.click(await screen.findByRole('button', { name: 'GitHub repositories' }));
    const search = await screen.findByRole('searchbox');
    await userEvent.click(screen.getByRole('switch', { name: 'Select multiple' }));
    await userEvent.type(search, 'field');
    await expect(
      screen.queryByRole('button', { name: 'studio/design-system' }),
    ).not.toBeInTheDocument();
    const first = await screen.findByRole('button', { name: /studio\/field-notes/ });
    await expect(first.querySelector('img')).toBeInTheDocument();
    await userEvent.click(first);
    await userEvent.clear(search);
    await userEvent.click(await screen.findByRole('button', { name: 'studio/design-system' }));
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    await expect(
      canvas.getByRole('button', { name: 'Sources: studio/field-notes + 1' }),
    ).toBeVisible();
  },
};

export const RemoteContext: Story = {
  args: { remote: true },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Sources: Add repositories' }));
    await expect(await screen.findByRole('button', { name: 'Choose folders…' })).toBeDisabled();
  },
};

export const SavedChat: Story = {
  args: { saved: true, connected: false },
  play: async ({ canvas }) => {
    const sources = canvas.getByRole('list', { name: 'Sources' });
    await expect(within(sources).getByText('studio/field-notes')).toBeVisible();
    await expect(within(sources).getByText('studio/design-system')).toBeVisible();
    await expect(canvas.queryByRole('button', { name: /^Sources:/ })).not.toBeInTheDocument();
  },
};
export const FoldersOnly: Story = {
  args: { connected: false },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole('button', { name: /^Sources:/ }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Choose folders…' })).toBeVisible(),
    );
    await expect(
      screen.queryByRole('button', { name: 'GitHub repositories' }),
    ).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Choose folders…' }));
    await expect(
      await canvas.findByRole('button', { name: 'Sources: Field Notes + 1' }),
    ).toBeVisible();
  },
};

export const ComposerContext: Story = {};
