'use client';
import {
  type MapQuery,
  type MemoryConflict,
  type MemoryMap,
  memoryKindSchema,
} from '@jian/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Search, SlidersHorizontal, X } from 'lucide-react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { matchingMemories } from '../../components/memories/memory-actions';
import {
  Action,
  FilterDate,
  FilterSelect,
  iconButton,
  SearchField,
  surfaceCard,
  TextArea,
} from '../../kit';
import type { Memory } from '../../lib/api';

import { agentPath } from '../../lib/navigation';
import { useAgent, useProjects } from '../../lib/query/agent';
import { keys } from '../../lib/query/keys';
import { useActions } from '../../lib/workspace';
import { useRouter } from '../../platform/navigation';

import { MapControls, MemoryCanvas } from './memory-canvas';
import { memoryColors } from './memory-colors';
import { type Editor, MemoryEditor } from './memory-editor';
import { MemoryPage } from './memory-page';

export function MemoriesWaiting() {
  return (
    <p role="status" className="m-auto text-sm text-muted">
      Loading memories…
    </p>
  );
}
function Review({ conflict: c, open }: { conflict: MemoryConflict; open: (key: string) => void }) {
  const router = useRouter();
  const [context, setContext] = useState('');
  const { id } = useAgent();
  const { api, busy, mutate } = useActions();
  const decide = (choice: 'accept' | 'dismiss' | 'both') =>
    void mutate(
      () =>
        api.resolveMemoryConflict(id, c.id, {
          choice,
          expectedVersion: c.version,
          ...(choice === 'both' ? { context } : {}),
        }),
      'Review complete.',
    );
  return (
    <article className={`${surfaceCard} grid gap-3 p-4 text-sm`}>
      <button
        className="text-left font-medium hover:underline"
        type="button"
        onClick={() => open(c.key)}
      >
        {c.key} · {c.reason}
      </button>
      <div>
        <p className="text-xs text-muted">Current</p>
        {c.current}
      </div>
      <div>
        <p className="text-xs text-muted">Proposed</p>
        {c.proposal}
      </div>
      {[...new Set(c.sources)].map((source, index) => (
        <button
          key={source}
          type="button"
          className="text-left text-xs text-muted hover:underline"
          onClick={() => router.push(agentPath(id, `sessions/${source}`))}
        >
          Source conversation {index + 1} ↗
        </button>
      ))}
      <TextArea
        rows={2}
        maxLength={4000}
        label="When do both apply?"
        value={context}
        onChange={(e) => setContext(e.target.value)}
      />
      <div className="flex flex-wrap gap-2">
        <Action disabled={busy} onClick={() => decide('dismiss')}>
          Keep current
        </Action>
        <Action disabled={busy || !context.trim()} onClick={() => decide('both')}>
          Save combined text
        </Action>
        <Action disabled={busy} tone="primary" onClick={() => decide('accept')}>
          Use proposal
        </Action>
      </div>
    </article>
  );
}

type Mode = 'graph' | 'review';
type Selection = {
  open: string;
  select: (key: string) => void;
  mode?: string;
  date?: string;
  change?: (mode: Mode, date: string) => void;
};
const empty: MemoryMap = { nodes: [], edges: [], pending: 0 };
// A panel opening over a node must let the second click reach the map.
// This temporary hit-test override expires independently of the entrance motion.
function allowMapDoubleClick(panel: HTMLDivElement | null) {
  panel?.animate?.([{ pointerEvents: 'none' }, { pointerEvents: 'none' }], 300);
}

export function MemoriesPage({ selection }: { selection?: Selection } = {}) {
  const { id } = useAgent();
  const { api } = useActions();
  const projects = useProjects();
  const cached = useQueryClient().getQueryData<Memory[]>(keys.memories(id)) ?? [];
  const [local, setLocal] = useState('');
  const open = selection?.open ?? local;

  const [search, setSearch] = useState(false);
  const [limit, setLimit] = useState(60);
  const finder = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (search) finder.current?.querySelector('input')?.focus();
  }, [search]);
  const select = (key: string) => {
    if (key) setSearch(false);
    (selection?.select ?? setLocal)(key);
  };
  const [view, setView] = useState<Mode>('graph');
  const mode = selection?.mode === 'review' ? 'review' : selection ? 'graph' : view;
  const [day, setDay] = useState('');
  const date = selection?.date ?? day;
  const change = (next: Mode, when: string) => {
    setSearch(false);
    if (!selection) setLocal('');
    setView(next);
    setDay(when);
    selection?.change?.(next, when);
  };
  const [filters, setFilters] = useState(Boolean(date));
  const [kind, setKind] = useState('');
  const [projectId, setProject] = useState('');
  const [origin, setOrigin] = useState('');
  const [offset, setOffset] = useState(0);
  const [editor, setEditor] = useState<Editor>();
  const [query, setQuery] = useState('');
  const q = useDeferredValue(query.trim());
  const at =
    date && Number.isFinite(Date.parse(date))
      ? new Date(`${date}T23:59:59.999`).toISOString()
      : undefined;

  const params: MapQuery = {
    q: q || undefined,
    at,
    projectId: projectId || undefined,
    origin: origin === 'agent' || origin === 'owner' ? origin : undefined,
  };
  const prefix = keys.memories(id);
  const page = useQuery({
    queryKey: [...prefix, 'map', params],
    queryFn: ({ signal }) => api.memoryMap(id, params, signal),
    enabled: !!api.memoryMap,
    structuralSharing: false,
  });
  const focused = useQuery({
    queryKey: [...prefix, 'focus', open, at, 1],
    queryFn: () => api.memoryGraph(id, { focus: open, at }),
    enabled: !!api.memoryGraph && !!open,
  });
  const review = useQuery({
    queryKey: [...prefix, 'conflicts', offset],
    queryFn: () => api.memoryConflicts(id, { cursor: String(offset) }),
    enabled: mode === 'review',
  });
  const fallback = useMemo(
    () =>
      page.data
        ? []
        : matchingMemories(at ? [] : cached, query, new Map(projects.map((p) => [p.id, p.name]))),
    [page.data, at, cached, projects, query],
  );
  const results = useMemo<MemoryMap>(
    () =>
      page.data ??
      (fallback.length
        ? {
            ...empty,
            nodes: fallback.map((n) => ({
              key: n.key,
              title: n.title ?? n.key,
              kind: n.kind ?? 'fact',
              importance: n.importance ?? 0.5,
              disputed: !!n.disputed,
            })),
          }
        : empty),
    [page.data, fallback],
  );
  // Derive the legend before applying its own filter so types stay directly switchable.
  const types = useMemo(() => {
    const present = new Set(results.nodes.map((node) => node.kind));
    return memoryKindSchema.options.filter((type) => present.has(type));
  }, [results]);
  const map = useMemo(() => {
    if (!kind) return results;
    const nodes = results.nodes.filter((node) => node.kind === kind);
    const keys = new Set(nodes.map((node) => node.key));
    const edges = results.edges.filter((edge) => keys.has(edge.source) && keys.has(edge.target));
    return { ...results, nodes, edges };
  }, [results, kind]);
  const detail = (focused.data?.nodes ?? fallback).find((n) => n.key === open);
  const active = [projectId, origin, date].filter(Boolean).length;
  const clear = () => {
    setQuery('');
    setKind('');
    setProject('');
    setOrigin('');
    setLimit(60);
    change('graph', '');
  };
  const filtersChanged = () => {
    setLimit(60);
    setOffset(0);
    if (open) select('');
  };
  const filterType = (value: string) => {
    setKind(value);
    filtersChanged();
  };
  const more = map.pending > offset + 60;
  const addMemory = (
    <Action tone="outline" size="field" onClick={() => setEditor({ mode: 'create' })}>
      <Plus size={14} aria-hidden="true" />
      Add memory
    </Action>
  );
  const still = useReducedMotion();
  const reviewing = mode === 'review' && !open;
  const showReview = reviewing
    ? undefined
    : () => {
        setOffset(0);
        change('review', date);
      };
  return (
    <div className="relative isolate flex min-h-0 min-w-0 flex-1 overflow-hidden bg-canvas @container">
      <h1 className="sr-only">Memories</h1>
      <div className="absolute inset-0 opacity-40 [background-image:radial-gradient(circle,color-mix(in_srgb,var(--muted)_32%,transparent)_1px,transparent_1px)] [background-size:28px_28px]" />
      <div
        className={`absolute inset-0 @container ${open ? '@3xl:[--map-right:25rem] @max-3xl:[--map-bottom:56%]' : ''} [--map-right:0px] [--map-bottom:0px]`}
      >
        {!map.nodes.length && (
          <div className="absolute inset-0 grid place-content-center justify-items-center gap-3 text-sm text-muted">
            {page.error ? (
              <>
                <p role="alert">Could not load the map.</p>
                <Action size="field" onClick={() => void page.refetch()}>
                  Retry
                </Action>
              </>
            ) : page.isFetching ? (
              <MemoriesWaiting />
            ) : q || active || kind ? (
              <>
                <p>No memory matches.</p>
                {kind ? (
                  <Action size="field" onClick={() => filterType('')}>
                    Clear {kind} filter
                  </Action>
                ) : (
                  <Action size="field" onClick={clear}>
                    Clear search
                  </Action>
                )}
              </>
            ) : (
              <>
                <p>No memories here yet.</p>
                {addMemory}
              </>
            )}
          </div>
        )}

        {map.nodes.length > 0 ? (
          <MemoryCanvas at={at} graph={map} focus={open} select={select} review={showReview} />
        ) : (
          <MapControls pending={map.pending} review={showReview} />
        )}
        <div className="pointer-events-none absolute inset-0 right-(--map-right) bottom-(--map-bottom) @container transition-[right,bottom] duration-400 ease-out motion-reduce:transition-none [&>*]:pointer-events-auto">
          {types.length > 0 && (
            <div
              className={`glass absolute bottom-5 left-5 max-h-[65%] ${open ? '@max-2xl:hidden' : ''} w-[150px] overflow-y-auto rounded-2xl p-1.5 text-xs text-muted @max-2xl:bottom-20 @max-2xl:left-3`}
            >
              <h2 className="p-1.5 text-[13px] font-semibold text-ink">Filters</h2>
              <ul aria-label="Memory types" className="grid gap-y-[0.5px]">
                {types.map((type) => (
                  <li key={type}>
                    <button
                      type="button"
                      aria-pressed={kind === type}
                      onClick={() => filterType(kind === type ? '' : type)}
                      className="flex w-full items-center gap-1.5 rounded-lg px-1.5 py-1.5 capitalize hover:bg-glass-hover hover:text-ink aria-pressed:bg-glass-press aria-pressed:text-ink"
                    >
                      <span
                        aria-hidden="true"
                        className="size-2 shrink-0 rounded-full"
                        style={{ backgroundColor: memoryColors[type] }}
                      />
                      {type}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {search && (
            <div
              ref={finder}
              className="glass absolute inset-x-3 bottom-20 z-10 mx-auto grid max-h-[65%] max-w-xl gap-2 overflow-y-auto rounded-2xl p-3"
            >
              <div className="flex gap-2">
                <SearchField
                  className="min-w-0 flex-1"
                  label="Search memories"
                  value={query}
                  onValueChange={(v) => {
                    setQuery(v.slice(0, 200));
                    filtersChanged();
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') setSearch(false);
                    if (e.key === 'Enter' && q === query.trim() && map.nodes[0])
                      select(map.nodes[0].key);
                  }}
                />
                <Action
                  size="field"
                  tone="outline"
                  className="aria-expanded:bg-glass-press"
                  aria-expanded={filters}
                  onClick={() => setFilters(!filters)}
                >
                  <SlidersHorizontal size={14} aria-hidden="true" />
                  Filters{active > 0 && ` (${active})`}
                </Action>
                {(q || active > 0 || kind) && (
                  <Action size="field" tone="quiet" onClick={clear}>
                    Clear
                  </Action>
                )}
              </div>
              {filters && (
                <div className="grid grid-cols-1 gap-2 @lg:grid-cols-3">
                  <FilterSelect
                    className="justify-between"
                    label="Project"
                    value={projectId}
                    options={[
                      { label: 'All projects', value: '' },
                      ...projects.map((p) => ({ value: p.id, label: p.name })),
                    ]}
                    onValueChange={(v) => {
                      setProject(v);
                      filtersChanged();
                    }}
                  />
                  <FilterSelect
                    className="justify-between"
                    label="Source"
                    value={origin}
                    options={[
                      { label: 'All sources', value: '' },
                      { label: 'You', value: 'owner' },
                      { label: 'Agent', value: 'agent' },
                    ]}
                    onValueChange={(v) => {
                      setOrigin(v);
                      filtersChanged();
                    }}
                  />
                  <FilterDate
                    label="As of"
                    placeholder="As of date"
                    value={date}
                    onChange={(day) => {
                      change('graph', day);
                      setSearch(true);
                      setOffset(0);
                    }}
                  />
                </div>
              )}
              {map.nodes.length > 0 && (
                <div className="max-h-44 overflow-y-auto">
                  {map.nodes.slice(0, limit).map((n) => (
                    <button
                      type="button"
                      className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[13px] hover:bg-glass-hover"
                      key={n.key}
                      onClick={() => select(n.key)}
                    >
                      <span className="flex-1 truncate">{n.title || n.key}</span>
                      <span className="text-xs capitalize text-muted">{n.kind}</span>
                    </button>
                  ))}
                  {map.nodes.length > limit && (
                    <Action size="small" tone="quiet" onClick={() => setLimit((n) => n + 60)}>
                      Show more
                    </Action>
                  )}
                </div>
              )}
            </div>
          )}
          <div className="glass absolute bottom-5 left-1/2 flex -translate-x-1/2 items-center gap-1 rounded-full p-1.5">
            <button
              type="button"
              className={iconButton}
              title="Search memories"
              aria-label="Search memories"
              aria-expanded={search}
              onClick={() => setSearch(!search)}
            >
              {search ? <X size={16} /> : <Search size={16} />}
            </button>
            {map.nodes.length > 0 && (
              <button
                type="button"
                className={iconButton}
                title="Add memory"
                aria-label="Add memory"
                onClick={() => setEditor({ mode: 'create' })}
              >
                <Plus size={16} />
              </button>
            )}
          </div>
        </div>
      </div>
      {reviewing && (
        <div className="glass absolute inset-x-3 bottom-3 top-[calc(var(--chrome-top,0px)+0.75rem)] z-20 grid content-start gap-3 overflow-auto rounded-2xl p-3 @3xl:left-auto @3xl:w-[22rem]">
          <div className="flex items-center justify-between">
            <h2 className="font-medium">Review</h2>
            <button
              className={iconButton}
              aria-label="Graph"
              type="button"
              onClick={() => change('graph', date)}
            >
              <X size={16} />
            </button>
          </div>
          {review.isPending && (
            <p role="status" className="text-sm text-muted">
              Loading reviews…
            </p>
          )}
          {review.data?.map((c) => (
            <Review key={c.id} conflict={c} open={select} />
          ))}
          {review.error && <p role="alert">Could not load pending reviews.</p>}
          {review.data?.length === 0 && (
            <p className={`${surfaceCard} p-4 text-sm text-muted`}>No conflicts to review.</p>
          )}
          {(more || offset > 0) && (
            <div className="flex gap-2">
              <Action size="small" disabled={!offset} onClick={() => setOffset(offset - 60)}>
                Previous
              </Action>
              <Action size="small" disabled={!more} onClick={() => setOffset(offset + 60)}>
                Next
              </Action>
            </div>
          )}
        </div>
      )}
      <AnimatePresence>
        {open && (
          <motion.div
            key="memory-panel"
            ref={allowMapDoubleClick}
            initial={{ opacity: 0, x: still ? 0 : 28, y: still ? 0 : 10, scale: still ? 1 : 0.975 }}
            animate={{ opacity: 1, x: 0, y: 0, scale: 1 }}
            exit={{
              opacity: 0,
              x: still ? 0 : 20,
              scale: still ? 1 : 0.98,
              transition: { duration: still ? 0 : 0.18 },
            }}
            transition={{ duration: still ? 0 : 0.4, ease: [0.22, 1, 0.36, 1] }}
            className="glass absolute inset-x-3 bottom-3 top-[44%] z-20 flex min-h-0 flex-col overflow-hidden rounded-3xl @3xl:top-[calc(var(--chrome-top,0px)+0.75rem)] @3xl:left-auto @3xl:w-96"
          >
            {detail ? (
              <MemoryPage
                key={open}
                memory={detail}
                edges={focused.data?.edges ?? []}
                nodes={focused.data?.nodes ?? fallback}
                follow={select}
                edit={setEditor}
                historical={!!at}
              />
            ) : (
              <div className="flex items-center justify-between gap-3 p-5 text-sm text-muted">
                <span role="status">
                  {focused.isFetching ? 'Loading memory…' : 'Memory unavailable.'}
                </span>
                <Action onClick={() => select('')}>Back</Action>
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>
      {editor && (
        <MemoryEditor editor={editor} close={() => setEditor(undefined)} select={select} />
      )}
    </div>
  );
}
