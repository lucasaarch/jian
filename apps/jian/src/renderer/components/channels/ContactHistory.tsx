import { useQuery } from '@tanstack/react-query';
import type { Contact } from '../../api/channels';
import type { WorkspaceAgent } from '../../hooks/workspace/useWorkspaceAgents';
import { historyRows } from '../../lib/chat/messages';
import { conversationMessagesQuery } from '../../queries/conversations';
import { GeneratedAudio } from '../chat/GeneratedAudio';
import { GeneratedImage } from '../chat/GeneratedImage';
import { Markdown } from '../chat/Markdown';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { Page } from '../ui/Page';

export function ContactHistory({
  agent,
  contact,
  conversationId,
  onBack,
}: {
  agent: WorkspaceAgent;
  contact: Contact;
  conversationId: string;
  onBack: () => void;
}) {
  const { gatewayId, id } = agent;
  const history = useQuery(conversationMessagesQuery(gatewayId, id, conversationId));
  const rows = historyRows(history.data);
  return (
    <Page
      title={contact.title || contact.address}
      byline="Read-only conversation"
      outer={{ label: 'Contacts', onGo: onBack }}
    >
      {history.isPending ? <Card role="status">Loading conversation…</Card> : null}
      {history.error ? (
        <Card role="alert">
          <p>{history.error.message}</p>
          <Button size="sm" type="button" onClick={() => void history.refetch()}>
            Try again
          </Button>
        </Card>
      ) : null}
      {history.data && !rows.length ? <Card>No messages yet.</Card> : null}
      <div role="log" aria-label="Contact conversation" className="grid gap-3">
        {rows.map((row) => {
          if (row.role === 'image')
            return <GeneratedImage key={row.id} row={row} gatewayId={gatewayId} />;
          if (row.role === 'audio')
            return <GeneratedAudio key={row.id} row={row} gatewayId={gatewayId} />;
          if (row.role !== 'user' && row.role !== 'assistant') return null;
          return (
            <Card key={row.id} padding="sm">
              <p className="mb-1 font-medium">
                {row.role === 'user' ? contact.title || contact.address : agent.name}
              </p>
              {row.role === 'assistant' ? (
                <Markdown text={row.text} />
              ) : (
                <p className="whitespace-pre-wrap wrap-anywhere">{row.text}</p>
              )}
              {row.files?.length ? (
                <p className="text-sm text-muted">{row.files.join(', ')}</p>
              ) : null}
            </Card>
          );
        })}
      </div>
    </Page>
  );
}
