import type { AgentSummary, MemoryView } from '@jian/protocol';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { useDeferredValue, useState } from 'react';
import { messageOf } from '../../hooks/threadKeys';
import { useMemories, useMemoryActions } from '../../hooks/useMemories';
import { when } from '../../lib/format';
import { ActionMenu } from '../ActionMenu';
import { Button } from '../Button';
import { ConfirmDialog } from '../ConfirmDialog';
import { Page } from '../Page';
import { SearchField } from '../SearchField';
import { MemoryDialog } from './MemoryDialog';
import { Empty, Row, Rows, RowTitle, Trouble } from './parts';

const origins: Record<string, string> = {
  dm: 'Learned in a private chat',
  group: 'Learned in a group',
  channel: 'Learned in a chat of another app',
  manual: 'Written by a person',
  imported: 'From before',
};

/** All an agent keeps in memory, of every conversation it had. */
export function MemoriesPage({
  gatewayUrl,
  agent,
  onBack,
}: {
  gatewayUrl: string;
  agent: AgentSummary;
  onBack: () => void;
}) {
  const [typed, setTyped] = useState('');
  const query = useDeferredValue(typed.trim());
  const { data, error, refetch, hasNextPage, isFetchingNextPage, fetchNextPage } = useMemories(
    gatewayUrl,
    agent.id,
    query,
  );
  const { write, remove } = useMemoryActions(gatewayUrl, agent.id);
  // The memory stays while its dialog leaves, so the words in it do too.
  const [chosen, setChosen] = useState<MemoryView | null>(null);
  const [asking, setAsking] = useState<'write' | 'remove' | null>(null);
  const ask = (memory: MemoryView | null, what: 'write' | 'remove') => {
    setChosen(memory);
    setAsking(what);
  };
  const onOpenChange = (open: boolean) => {
    if (!open) setAsking(null);
  };
  const memories = data?.pages.flatMap((page) => page.items);

  return (
    <Page
      title="Memories"
      intro={`What ${agent.name} remembers. It comes up by itself where it fits what is said.`}
      outer={{ label: agent.name, onGo: onBack }}
      actions={
        <Button type="button" size="sm" onClick={() => ask(null, 'write')}>
          <Plus size={14} aria-hidden="true" /> New memory
        </Button>
      }
      toolbar={<SearchField label="Search memories" value={typed} onChange={setTyped} />}
    >
      {error ? <Trouble error={messageOf(error)} onRetry={() => void refetch()} /> : null}
      {memories && memories.length > 0 ? (
        <Rows label="Memories">
          {memories.map((memory) => (
            <Row
              key={memory.key}
              title={<RowTitle onOpen={() => ask(memory, 'write')}>{memory.key}</RowTitle>}
              note={
                <>
                  <p className="line-clamp-2 whitespace-pre-line">{memory.content}</p>
                  <p className="text-xs">
                    {origins[memory.origin.kind] ?? memory.origin.kind}
                    {memory.expiresAt
                      ? `, until ${when(memory.expiresAt)}`
                      : `, ${when(memory.updatedAt)}`}
                  </p>
                </>
              }
            >
              <div className="-mr-2">
                <ActionMenu
                  label={`More about ${memory.key}`}
                  actions={[
                    { label: 'Edit', icon: Pencil, onSelect: () => ask(memory, 'write') },
                    {
                      label: 'Forget',
                      icon: Trash2,
                      danger: true,
                      onSelect: () => ask(memory, 'remove'),
                    },
                  ]}
                />
              </div>
            </Row>
          ))}
        </Rows>
      ) : memories ? (
        <Empty>
          {query
            ? 'None is found by that.'
            : 'Nothing yet. It keeps what matters as you talk, and you can write it something here.'}
        </Empty>
      ) : null}
      {hasNextPage ? (
        <Button
          type="button"
          size="sm"
          className="justify-self-center"
          disabled={isFetchingNextPage}
          onClick={() => void fetchNextPage()}
        >
          Show more
        </Button>
      ) : null}
      <MemoryDialog
        open={asking === 'write'}
        memory={chosen}
        busy={write.isPending}
        onSave={(written) => write.mutate(written, { onSuccess: () => setAsking(null) })}
        onOpenChange={onOpenChange}
      />
      <ConfirmDialog
        open={asking === 'remove'}
        title={`Forget ${chosen?.key ?? ''}?`}
        text={`${agent.name} no longer knows it, in any conversation. It cannot be undone.`}
        action="Forget"
        busy={remove.isPending}
        onOpenChange={onOpenChange}
        onConfirm={() => {
          if (chosen)
            remove.mutate(
              { key: chosen.key, version: chosen.version },
              { onSuccess: () => setAsking(null) },
            );
        }}
      />
    </Page>
  );
}
