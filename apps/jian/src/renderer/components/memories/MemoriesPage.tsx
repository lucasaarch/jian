import { useInfiniteQuery } from '@tanstack/react-query';
import { Brain, Plus } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { WorkspaceAgent } from '../../hooks/workspace/useWorkspaceAgents';
import { type AgentMemory, type MemoryKind, memoriesQuery } from '../../queries/memories';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { EmptyState, NoMatches } from '../ui/EmptyState';
import { Page } from '../ui/Page';
import { SearchField } from '../ui/SearchField';
import { Segmented } from '../ui/Segmented';
import { MemoryInspector } from './MemoryInspector';
import { MemoryMark, memoryTimestamp } from './MemoryMark';

type Filter = 'all' | MemoryKind;
const kinds: readonly { value: Filter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'permanent', label: 'Permanent' },
  { value: 'flash', label: 'Flash' },
];
function MemoryCard({
  memory,
  selected,
  open,
}: {
  memory: AgentMemory;
  selected: boolean;
  open: () => void;
}) {
  return (
    <Card padding="none" className="overflow-hidden">
      <button
        type="button"
        aria-expanded={selected}
        aria-label={`Open ${memory.key}`}
        onClick={open}
        className="grid h-full w-full min-w-0 grid-cols-1 content-start gap-2.5 p-4 text-left transition-colors hover:bg-glass-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent aria-expanded:bg-glass-press"
      >
        <span className="flex min-w-0 items-center gap-2">
          <MemoryMark flash={Boolean(memory.expiresAt)} />
          <span className="truncate text-sm font-semibold" title={memory.key}>
            {memory.key}
          </span>
        </span>
        <span className="line-clamp-3 text-sm leading-relaxed text-muted wrap-anywhere">
          {memory.content}
        </span>
        <span className="text-xs text-muted">
          {memory.expiresAt
            ? `Expires ${memoryTimestamp(memory.expiresAt)}`
            : `Updated ${memoryTimestamp(memory.updatedAt)}`}
        </span>
      </button>
    </Card>
  );
}

type Selection = { kind: 'new' } | { kind: 'item'; key: string };

export function MemoriesPage({ agent }: { agent: WorkspaceAgent }) {
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState<Filter>('all');
  const [selected, setSelected] = useState<Selection>();
  const restoreFocus = useRef<HTMLElement | null>(null);
  const list = useInfiniteQuery(
    memoriesQuery(agent.gatewayId, agent.id, query, kind === 'all' ? undefined : kind),
  );
  const items = [
    ...new Map(
      list.data?.pages.flatMap(({ items }) => items.map((memory) => [memory.key, memory] as const)),
    ).values(),
  ];

  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(search.trim().slice(0, 200)), 180);
    return () => window.clearTimeout(timer);
  }, [search]);

  const open = (selection: Selection) => {
    restoreFocus.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setSelected(selection);
  };
  const close = useCallback(() => {
    setSelected(undefined);
    requestAnimationFrame(() => restoreFocus.current?.focus());
  }, []);

  return (
    <>
      <Page
        title="Memories"
        intro="Permanent memories stay across conversations. Flash memories expire automatically."
        toolbar={
          <>
            <div className="min-w-40 flex-1">
              <SearchField label="Search memories" value={search} onChange={setSearch} />
            </div>
            <Segmented label="Memory type" value={kind} options={kinds} onChange={setKind} />
            <Button type="button" size="field" onClick={() => open({ kind: 'new' })}>
              <Plus size={14} aria-hidden="true" />
              New memory
            </Button>
          </>
        }
      >
        {list.isPending ? (
          <Card role="status" className="text-sm text-muted">
            Loading memories…
          </Card>
        ) : null}
        {list.isError ? (
          <Card role="alert" className="flex flex-wrap items-center justify-between gap-3 text-sm">
            <span>{list.error.message}</span>
            <Button type="button" size="field" onClick={() => void list.refetch()}>
              Retry
            </Button>
          </Card>
        ) : null}
        {!list.isPending && !list.isError && !items.length ? (
          query || kind !== 'all' ? (
            <NoMatches
              title="No matching memories"
              onClear={() => {
                setSearch('');
                setQuery('');
                setKind('all');
              }}
            />
          ) : (
            <EmptyState
              placement="page"
              icon={Brain}
              title="No memories yet"
              description="Add a memory to help this agent remember details across conversations."
            />
          )
        ) : null}
        {items.length ? (
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,17rem),1fr))] gap-3">
            {items.map((memory) => (
              <MemoryCard
                key={memory.key}
                memory={memory}
                selected={selected?.kind === 'item' && selected.key === memory.key}
                open={() => open({ kind: 'item', key: memory.key })}
              />
            ))}
          </div>
        ) : null}
        {list.hasNextPage ? (
          <div>
            <Button
              type="button"
              size="field"
              disabled={list.isFetching}
              onClick={() => void list.fetchNextPage()}
            >
              {list.isFetchingNextPage ? 'Loading…' : 'Load more'}
            </Button>
          </div>
        ) : null}
      </Page>
      {selected ? (
        <MemoryInspector
          key={selected.kind === 'new' ? 'new' : `item:${selected.key}`}
          gatewayId={agent.gatewayId}
          agentId={agent.id}
          memoryKey={selected.kind === 'item' ? selected.key : undefined}
          onClose={close}
          onOpen={(key) => setSelected({ kind: 'item', key })}
        />
      ) : null}
    </>
  );
}
