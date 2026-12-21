import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, screen, userEvent, within } from 'storybook/test';
import { OpenDiffContext, openConversationDiff } from '../../lib/chat/diff-focus';
import { ConversationTurnActivity } from '../chat/ConversationActivity';
import { Shell } from '../shell/Shell';
import { ConversationDiff } from './ConversationDiff';
import { ConversationInspector } from './ConversationInspector';

const scope = { gatewayId: 'local', agentId: 'fixture', conversationId: 'review' };
const patch = [
  'diff --git a/src/settings.ts b/src/settings.ts',
  '--- a/src/settings.ts',
  '+++ b/src/settings.ts',
  '@@ -1,2 +1,2 @@',
  '-export const timeout = 5;',
  '+export const timeout = 10;',
  ' export const retries = 2;',
  'diff --git a/README.md b/README.md',
  '--- a/README.md',
  '+++ b/README.md',
  '@@ -0,0 +1 @@',
  '+The default timeout is 10 seconds.',
].join('\n');

const meta = {
  title: 'Workspace/Conversation Diff',
  component: ConversationDiff,
  parameters: { layout: 'fullscreen' },
  render: () => (
    <div className="h-dvh">
      <Shell>
        <ConversationInspector {...scope} adoptDraft={false} />
        <OpenDiffContext.Provider value={(patch) => openConversationDiff({ ...scope, patch })}>
          <ConversationTurnActivity
            row={{
              id: 'activity',
              role: 'activity',
              live: false,
              calls: [
                {
                  id: 'git-diff',
                  name: 'git_diff',
                  offset: 0,
                  result: { output: { exitCode: 0, output: patch }, failed: false },
                },
              ],
            }}
          />
        </OpenDiffContext.Provider>
      </Shell>
    </div>
  ),
} satisfies Meta<typeof ConversationDiff>;

export default meta;

export const InspectChanges: StoryObj<typeof meta> = {
  args: { patch, onClose: () => {} },
  play: async () => {
    await userEvent.click(screen.getByRole('button', { name: /git diff/i }));
    await userEvent.click(await screen.findByRole('button', { name: 'View diff' }));
    const inspector = within(await screen.findByRole('complementary', { name: 'Inspector' }));
    await expect(inspector.getByText('export const timeout = 10;')).toBeVisible();
    await userEvent.type(
      inspector.getByRole('textbox', { name: 'Filter changed files' }),
      'readme',
    );
    await expect(inspector.queryByText('src/settings.ts')).not.toBeInTheDocument();
    await expect(inspector.getByText('README.md')).toBeVisible();
    const wrap = inspector.getByRole('button', { name: 'Wrap lines' });
    await userEvent.click(wrap);
    await expect(wrap).toHaveAttribute('aria-pressed', 'true');
  },
};
