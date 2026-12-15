import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, screen, waitFor, within } from 'storybook/test';
import { useProjectRepositories } from '../../hooks/chat/useProjectRepositories';
import type { SourceChoice } from '../../lib/chat/recent-sources';
import { Shell } from '../shell/Shell';
import { ChatContextBar, type ChatSources, ConversationSources } from './ChatContextBar';
import { Composer } from './Composer';

function Example({
  initialSources,
  remote = false,
  connected = true,
  recentSources,
  repositories,
}: {
  initialSources?: ChatSources;
  remote?: boolean;
  connected?: boolean;
  recentSources?: readonly SourceChoice[];
  repositories?: Parameters<typeof ChatContextBar>[0]['repositories'];
}) {
  const [draft, setDraft] = useState('');
  const [saved, setSaved] = useState(false);
  const [sources, setSources] = useState(initialSources);
  return (
    <div className="flex min-h-128 flex-col justify-end bg-canvas p-6 text-ink">
      {saved ? <ConversationSources sources={sources} /> : null}
      <div className="mx-auto flex w-full max-w-2xl flex-col gap-2">
        <Composer
          agentName="Basil"
          value={draft}
          canSend
          working={false}
          canStop={false}
          onChange={setDraft}
          onSend={() => setSaved(true)}
          onStop={() => {}}
          sources={
            !saved ? (
              <ChatContextBar
                sources={sources}
                recentSources={recentSources}
                onSources={setSources}
                onPickFolders={
                  !remote
                    ? async () => [
                        '/home/basil/Projects/Field Notes',
                        '/home/basil/Projects/Handbook',
                      ]
                    : undefined
                }
                repositories={
                  repositories ?? {
                    connected,
                    items: [
                      { name: 'studio/field-notes', private: true },
                      { name: 'studio/design-system', private: false },
                    ],
                  }
                }
              />
            ) : null
          }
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
    await userEvent.click(first);
    await userEvent.clear(search);
    await userEvent.click(await screen.findByRole('button', { name: 'studio/design-system' }));
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    await expect(
      canvas.getByRole('button', { name: 'Sources: studio/field-notes + 1' }),
    ).toBeVisible();
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Sources' })).not.toBeInTheDocument(),
    );
  },
};

export const RemoteContext: Story = {
  args: { remote: true },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Sources: Add repositories' }));
    await expect(await screen.findByRole('button', { name: 'Choose folders…' })).toBeDisabled();
    await userEvent.keyboard('{Escape}');
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Sources' })).not.toBeInTheDocument(),
    );
  },
};

export const SavedChat: Story = {
  decorators: [
    (Story) => (
      <div className="h-dvh">
        <Shell contentVeil={false}>
          <Story />
        </Shell>
      </div>
    ),
  ],
  args: {
    initialSources: {
      kind: 'repositories',
      repositories: ['studio/field-notes', 'studio/design-system'],
    },
    connected: false,
  },
  play: async ({ canvas, userEvent }) => {
    const selector = canvas.getByRole('button', { name: 'Sources: studio/field-notes + 1' });
    const draft = canvas.getByRole('textbox', { name: 'Message Basil' });
    await expect(selector).toBeEnabled();
    await userEvent.type(draft, 'Hello');
    await userEvent.click(canvas.getByRole('button', { name: 'Send message' }));
    await expect(selector).not.toBeInTheDocument();
    await expect(canvas.queryByRole('button', { name: /^Sources:/ })).not.toBeInTheDocument();
    await expect(canvas.getByRole('textbox', { name: 'Message Basil' })).toBe(draft);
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
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Sources' })).not.toBeInTheDocument(),
    );
  },
};

function RecoveringSources() {
  const repositories = useProjectRepositories('local', 'basil', true);
  return <Example repositories={repositories} />;
}

let recoverRepositoryList: (() => void) | undefined;

export const RepositoryPreloadRecovers: Story = {
  render: () => <RecoveringSources />,
  beforeEach: () => {
    const originalFetch = window.fetch;
    let unavailable = true;
    const recovered = new Promise<void>((resolve) => {
      recoverRepositoryList = resolve;
    });
    window.fetch = async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init);
      if (new URL(request.url).pathname !== '/gateways/local/v1/projects/github/repositories')
        return originalFetch(input, init);
      if (unavailable) {
        unavailable = false;
        return Response.json({ error: 'Temporarily unavailable.' }, { status: 503 });
      }
      await recovered;
      return Response.json({
        connected: true,
        incomplete: false,
        hasMore: false,
        repositories: [{ name: 'studio/field-notes', private: false }],
      });
    };
    return () => {
      recoverRepositoryList?.();
      recoverRepositoryList = undefined;
      window.fetch = originalFetch;
    };
  },
  play: async ({ canvas, userEvent }) => {
    const draft = canvas.getByRole('textbox', { name: 'Message Basil' });
    await userEvent.type(draft, 'Check the notes');
    await userEvent.click(canvas.getByRole('button', { name: 'Sources: Add folders' }));
    await expect(screen.queryByRole('button', { name: 'GitHub repositories' })).toBeNull();
    await userEvent.click(await screen.findByRole('button', { name: 'Choose folders…' }));
    await userEvent.click(canvas.getByRole('button', { name: 'Sources: Field Notes + 1' }));
    recoverRepositoryList?.();
    const github = await waitFor(
      () => screen.getByRole('button', { name: 'GitHub repositories' }),
      {
        timeout: 3_000,
      },
    );
    await userEvent.click(github);
    await expect(await screen.findByRole('button', { name: 'studio/field-notes' })).toBeVisible();
    await userEvent.keyboard('{Escape}');
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Sources' })).not.toBeInTheDocument(),
    );
    await expect(draft).toHaveValue('Check the notes');
    await expect(canvas.getByRole('button', { name: 'Sources: Field Notes + 1' })).toBeEnabled();
  },
};

export const RecentSources: Story = {
  args: {
    recentSources: [
      { kind: 'folders', value: '/home/basil/Projects/Field Notes' },
      { kind: 'repositories', value: 'studio/design-system' },
      { kind: 'repositories', value: 'studio/old-private-repository' },
      { kind: 'repositories', value: 'STUDIO/DESIGN-SYSTEM' },
      ...Array.from({ length: 10 }, (_, index) => ({
        kind: 'folders' as const,
        value: `/home/basil/Projects/Project ${index + 1}`,
      })),
    ],
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole('button', { name: /^Sources:/ }));
    const picker = await screen.findByRole('dialog', { name: 'Sources' });
    const recent = within(picker).getByRole('group', { name: 'Recents' });
    await expect(
      within(recent)
        .getAllByRole('button')
        .map((button) => button.textContent),
    ).toEqual([
      'Field Notes',
      'studio/design-system',
      ...Array.from({ length: 8 }, (_, index) => `Project ${index + 1}`),
    ]);
    await userEvent.click(within(recent).getByRole('button', { name: 'Field Notes' }));
    await expect(canvas.getByRole('button', { name: 'Sources: Field Notes' })).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Sources: Field Notes' }));
    const reopened = await screen.findByRole('group', { name: 'Recents' });
    await expect(within(reopened).getByRole('button', { name: 'Field Notes' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await userEvent.click(within(reopened).getByRole('button', { name: 'studio/design-system' }));
    await expect(
      canvas.getByRole('button', { name: 'Sources: studio/design-system' }),
    ).toBeVisible();
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Sources' })).not.toBeInTheDocument(),
    );
  },
};

export const ComposerContext: Story = { tags: ['!test'] };
