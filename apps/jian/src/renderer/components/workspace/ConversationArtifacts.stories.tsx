import type { Meta, StoryObj } from '@storybook/react-vite';
import { artifactsApi } from '../../api/artifacts';
import { Shell } from '../shell/Shell';
import { Inspector, Sidebar } from '../shell/slots';
import { ConversationArtifacts } from './ConversationArtifacts';

const artifact = {
  id: '11111111-1111-4111-8111-111111111111',
  conversationId: '22222222-2222-4222-8222-222222222222',
  title: 'Launch notes',
  type: 'markdown',
  visibility: 'private',
  version: 2,
  publicPath: null,
  createdAt: '2026-12-21T12:00:00.000Z',
  updatedAt: '2026-12-21T12:10:00.000Z',
};
const document = `<!doctype html><html><body><h1>Launch notes</h1><p>Ready for review.</p></body></html>`;

function Example({
  focusLatest = true,
  conversationId = artifact.conversationId,
}: {
  focusLatest?: boolean;
  conversationId?: string | null;
} = {}) {
  return (
    <div className="h-dvh">
      <Shell>
        <Sidebar>
          <p>Conversation</p>
        </Sidebar>
        <Inspector veil onClose={() => {}}>
          <ConversationArtifacts
            gatewayId="fixture"
            agentId="33333333-3333-4333-8333-333333333333"
            conversationId={conversationId}
            shareBaseUrl="https://gateway.example.test"
            focusArtifactId={focusLatest ? artifact.id : undefined}
            focusRevision={focusLatest ? 1 : undefined}
            onClose={() => {}}
          />
        </Inspector>
      </Shell>
    </div>
  );
}

const meta = {
  title: 'Workspace/Conversation Artifacts',
  component: ConversationArtifacts,
  parameters: { layout: 'fullscreen' },
  render: () => <Example />,
  beforeEach: ({ id }) => {
    const original = window.fetch;
    const originalPreviewUrl = artifactsApi.previewUrl;
    const empty = id.endsWith('--empty');
    artifactsApi.previewUrl = () => `data:text/html,${encodeURIComponent(document)}`;
    window.fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (!url.pathname.includes('/artifacts')) return original(input, init);

      const body = url.pathname.endsWith('/document')
        ? { document }
        : /\/versions\/\d+$/.test(url.pathname)
          ? { artifactId: artifact.id, version: 2, content: '# Launch notes\n\nReady for review.' }
          : url.pathname.endsWith(`/${artifact.id}`) && init?.method === 'PATCH'
            ? { ...artifact, visibility: 'public', publicPath: '/v1/public-artifacts/test-token' }
            : empty
              ? []
              : [artifact];
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };
    return () => {
      window.fetch = original;
      artifactsApi.previewUrl = originalPreviewUrl;
    };
  },
} satisfies Meta<typeof ConversationArtifacts>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A conversation with its latest artifact open in the Inspector. */
export const LatestArtifact: Story = {
  args: {
    gatewayId: 'fixture',
    agentId: '33333333-3333-4333-8333-333333333333',
    conversationId: artifact.conversationId,
    onClose: () => {},
  },
};

/** A conversation that has not created an artifact yet. */
export const Empty: Story = {
  args: {
    gatewayId: 'fixture',
    agentId: '33333333-3333-4333-8333-333333333333',
    conversationId: artifact.conversationId,
    onClose: () => {},
  },
};

/** A conversation with artifacts in its list. */
export const ArtifactList: Story = {
  args: {
    gatewayId: 'fixture',
    agentId: '33333333-3333-4333-8333-333333333333',
    conversationId: artifact.conversationId,
    onClose: () => {},
  },
  render: () => <Example focusLatest={false} />,
};

/** An artifact panel opened from a new conversation. */
export const NewConversation: Story = {
  args: {
    gatewayId: 'fixture',
    agentId: '33333333-3333-4333-8333-333333333333',
    conversationId: null,
    onClose: () => {},
  },
  render: () => <Example focusLatest={false} conversationId={null} />,
};
