'use client';

import type { MemoryEdge } from '@jian/contracts';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowDownLeft,
  ArrowUpRight,
  Copy,
  FileText,
  History,
  Info,
  Link2,
  type LucideIcon,
  Merge,
  Pencil,
  Plus,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { motion, useReducedMotion } from 'motion/react';
import { type ReactNode, useId, useState } from 'react';
import { forgetNote, memoryActions } from '../../components/memories/memory-actions';
import { copy } from '../../components/sessions/artifacts/source';
import {
  Action,
  ConfirmDialog,
  Fold,
  FoldChevron,
  iconButton,
  MenuDivider,
  MenuEntry,
  MultiSelectField,
} from '../../kit';
import { useScrollGutter } from '../../kit/use-scroll-gutter';
import type { Memory } from '../../lib/api';

import { agentPath } from '../../lib/navigation';
import { useAgent, useProjects } from '../../lib/query/agent';
import { keys } from '../../lib/query/keys';
import { useActions } from '../../lib/workspace';
import { useRouter } from '../../platform/navigation';
import { MoreMenu } from '../plugins/plugin-page';
import { memoryColors } from './memory-colors';
import type { Editor } from './memory-editor';

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const when = (date: string) => dateTime.format(new Date(date));

function Section({
  icon: Icon,
  title,
  count,
  children,
}: {
  icon: LucideIcon;
  title: string;
  count?: number | undefined;
  children: ReactNode;
}) {
  const [expanded, toggle] = useState(false);
  const id = useId();
  return (
    <section className="min-w-0">
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={id}
        onClick={() => toggle(!expanded)}
        className="flex w-full items-center gap-2.5 px-3 py-3 text-left text-[13px] font-medium transition-colors hover:bg-glass-hover"
      >
        <Icon size={15} className="text-muted" aria-hidden="true" />
        <span className="flex-1">{title}</span>
        {count !== undefined && <span className="text-xs tabular-nums text-muted">{count}</span>}
        <FoldChevron open={expanded} className="text-muted" />
      </button>
      <Fold open={expanded} id={id}>
        <div className="grid min-w-0 gap-3 px-3 pb-4 pt-1 text-[13px]">{children}</div>
      </Fold>
    </section>
  );
}

function Stamp({ version, date }: { version: number; date: string }) {
  return (
    <span className="flex flex-wrap items-center gap-x-2 text-xs text-muted">
      <span>v{version}</span>
      <time dateTime={date}>{when(date)}</time>
    </span>
  );
}

export function MemoryPage({
  memory,
  edges,
  nodes,
  follow,
  edit,
  historical,
}: {
  memory: Memory;
  edges: MemoryEdge[];
  nodes: Memory[];
  follow: (key: string) => void;
  edit: (editor: Editor) => void;
  historical: boolean;
}) {
  const { id } = useAgent();
  const projects = useProjects();
  const actions = useActions();
  const { api, mutate, busy } = actions;
  const act = memoryActions(actions, id);
  const router = useRouter();
  const [asking, setAsking] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const key = memory.key;
  const prefix = [...keys.memories(id), key];
  const history = useQuery({
    queryKey: [...prefix, 'history'],
    queryFn: () => api.memoryHistory(id, key),
    enabled: !historical && !!api.memoryHistory,
  });
  const evidence = useQuery({
    queryKey: [...prefix, 'evidence'],
    queryFn: () => api.memoryEvidence(id, key),
    enabled: !historical && !!api.memoryEvidence,
  });
  const recalls = useQuery({
    queryKey: [...prefix, 'recalls'],
    queryFn: () => api.memoryRecalls(id, key),
    enabled: !historical && !!api.memoryRecalls,
  });
  const links = edges.filter((e) => e.source === key || e.target === key);
  const chat = (session: string) => router.push(agentPath(id, `sessions/${session}`));
  const still = useReducedMotion();
  const scroller = useScrollGutter();
  const kind = memory.kind ?? 'fact';
  const color = memoryColors[kind];
  const connected = links.map((edge) => ({
    edge,
    target: edge.source === key ? edge.target : edge.source,
  }));
  const others = (memory.links ?? []).filter((k) => !connected.some((c) => c.target === k));
  const connections = [...connected, ...others.map((target) => ({ target, edge: undefined }))];
  const previewCount = 4;
  const dates = [
    ['Updated', memory.updatedAt],
    ['Created', memory.createdAt],
    ['Valid from', memory.validFrom],
    ['Valid until', memory.validUntil],
  ] as const;
  const byKey = new Map(nodes.map((node) => [node.key, node]));
  const rows = connections.map(({ target, edge }) => {
    const other = byKey.get(target);
    const Direction = edge && edge.source !== key ? ArrowDownLeft : ArrowUpRight;
    return (
      <div
        key={edge?.id ?? target}
        className="flex min-w-0 items-center gap-1 pr-1.5 transition-colors hover:bg-glass-hover"
      >
        <button
          type="button"
          aria-label={`Open ${target}`}
          onClick={() => follow(target)}
          className="flex min-w-0 flex-1 items-center gap-3 py-3 pl-3.5 text-left"
        >
          <span
            className="size-2 shrink-0 rounded-full"
            style={{
              backgroundColor: other?.kind ? memoryColors[other.kind] : 'var(--muted)',
            }}
          />
          <span className="grid min-w-0 gap-0.5">
            <span className="text-[13px] font-medium leading-5">
              {other?.title || target.replaceAll('_', ' ')}
            </span>
            <span className="flex items-center gap-1 text-xs text-muted">
              <Direction
                size={12}
                aria-label={edge && edge.source !== key ? 'Incoming' : 'Outgoing'}
              />
              {edge?.relation.replaceAll('_', ' ') ?? 'related to'}
            </span>
          </span>
        </button>
        {!historical && (
          <button
            type="button"
            aria-label={`Unlink ${target}`}
            title="Remove connection"
            className={iconButton}
            onClick={() =>
              edge
                ? void mutate(() => api.deleteMemoryEdge(id, edge.id), 'Connection removed.')
                : void act.unlink(memory, target)
            }
          >
            <X size={13} />
          </button>
        )}
      </div>
    );
  });
  return (
    <motion.aside
      initial={{ opacity: still ? 1 : 0, y: still ? 0 : 7 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: still ? 0 : 0.25 }}
      aria-label="Memory details"
      className="relative flex min-h-0 min-w-0 flex-1 flex-col text-sm text-ink [overflow-wrap:anywhere]"
    >
      <div
        className="pointer-events-none absolute inset-0"
        style={{
          background: `radial-gradient(ellipse 110% 16rem at 0% 0%, ${color}20, transparent)`,
        }}
      />
      <div className="relative flex shrink-0 items-center gap-1 border-b border-glass-edge py-3 pl-5 pr-3">
        <span className="flex min-w-0 flex-1 items-center gap-2 text-[13px] font-medium capitalize">
          <span
            className="size-2.5 shrink-0 rounded-full"
            style={{ backgroundColor: color, boxShadow: `0 0 12px ${color}80` }}
          />
          {kind}
          <span className="rounded-md bg-glass-hover px-1.5 py-0.5 text-[11px] font-normal normal-case text-muted">
            v{memory.version}
          </span>
        </span>
        {!historical && (
          <>
            <button
              type="button"
              className={iconButton}
              aria-label="Edit"
              title="Edit"
              onClick={() => edit({ mode: 'edit', memory })}
            >
              <Pencil size={15} />
            </button>
            <MoreMenu>
              <MenuEntry
                icon={<Copy size={14} />}
                onClick={() => void copy(memory.content, 'Memory')}
              >
                Copy text
              </MenuEntry>
              <MenuEntry icon={<Merge size={14} />} onClick={() => edit({ mode: 'merge', memory })}>
                Merge
              </MenuEntry>
              <MenuDivider />
              <MenuEntry icon={<Trash2 size={14} />} danger onClick={() => setAsking(true)}>
                Forget
              </MenuEntry>
            </MoreMenu>
            <span className="mx-1 h-4 w-px bg-glass-edge" />
          </>
        )}
        <button
          type="button"
          className={iconButton}
          aria-label="Overview"
          title="Back to overview"
          onClick={() => follow('')}
        >
          <X size={17} />
        </button>
      </div>
      <div
        ref={scroller}
        className="relative min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain scroll-inset [scrollbar-gutter:stable_both-edges]"
      >
        <div className="grid min-w-0 gap-5 p-5 mx-[calc(-1*var(--scroll-gutter,0px))]">
          <div className="grid min-w-0 gap-2.5">
            <h2 className="text-balance text-xl font-semibold leading-snug tracking-tight">
              {memory.title || key.replaceAll('_', ' ')}
            </h2>
            {memory.disputed && <p className="text-xs text-warn">Pending review</p>}
            <p className="whitespace-pre-wrap text-[14px] leading-[1.65] text-ink/85">
              {memory.content}
            </p>
          </div>
          <section className="grid min-w-0 gap-2">
            <div className="flex items-center gap-2">
              <Link2 size={15} className="text-muted" />
              <h3 className="flex-1 text-[13px] font-medium">
                Connections <span className="ml-1 text-xs text-muted">{connections.length}</span>
              </h3>
              {!historical && (
                <button
                  type="button"
                  className={iconButton}
                  title="Add connection"
                  aria-label="Add connection"
                  onClick={() => edit({ mode: 'connect', memory })}
                >
                  <Plus size={16} />
                </button>
              )}
            </div>
            {connections.length === 0 && <p className="text-xs text-muted">No connections yet.</p>}
            {connections.length > 0 && (
              <div className="min-w-0 divide-y divide-glass-edge overflow-hidden rounded-2xl border border-glass-edge bg-glass-hover">
                {rows.slice(0, previewCount)}
                {rows.length > previewCount && (
                  <>
                    <Fold open={expanded}>
                      <div className="divide-y divide-glass-edge">{rows.slice(previewCount)}</div>
                    </Fold>
                    <button
                      type="button"
                      aria-expanded={expanded}
                      onClick={() => setExpanded(!expanded)}
                      className="flex w-full items-center justify-center gap-2 py-2.5 text-xs text-muted transition-colors hover:bg-glass-hover hover:text-ink"
                    >
                      {expanded ? 'Show fewer' : `Show ${rows.length - previewCount} more`}
                      <FoldChevron open={expanded} />
                    </button>
                  </>
                )}
              </div>
            )}
          </section>
          {!historical && projects.length > 0 && (
            <MultiSelectField
              label="Projects"
              placeholder="Not pinned to a project"
              options={projects.map((p) => ({ label: p.name, value: p.id }))}
              values={memory.projectIds ?? []}
              onValuesChange={(ids) => void act.setProjects(memory, ids)}
            />
          )}
          <div className="grid min-w-0 divide-y divide-glass-edge overflow-hidden rounded-2xl border border-glass-edge bg-glass-hover">
            <Section title="Details" icon={Info}>
              <dl aria-label="Details" className="grid gap-2 text-xs">
                <div className="flex justify-between gap-3">
                  <dt className="text-muted">Version</dt>
                  <dd>v{memory.version}</dd>
                </div>
                {memory.sharedFrom && (
                  <div className="flex justify-between gap-3">
                    <dt className="text-muted shrink-0">Shared by</dt>
                    <dd className="truncate">
                      {memory.sharedFrom.name} · v{memory.sharedFrom.version}
                    </dd>
                  </div>
                )}
                {dates.map(
                  ([label, date]) =>
                    date && (
                      <div key={label} className="flex justify-between gap-3">
                        <dt className="shrink-0 text-muted">{label}</dt>
                        <dd className="text-right">
                          <time dateTime={date}>{when(date)}</time>
                        </dd>
                      </div>
                    ),
                )}
                {!!memory.aliases?.length && (
                  <div className="grid gap-1">
                    <dt className="text-muted">Also known as</dt>
                    <dd>{memory.aliases.join(', ')}</dd>
                  </div>
                )}
              </dl>
            </Section>
            {!historical && (
              <>
                <Section title="Sources" icon={FileText} count={evidence.data?.length}>
                  {evidence.isError
                    ? 'Could not load sources.'
                    : evidence.isPending
                      ? 'Loading…'
                      : !evidence.data.length && 'No sources recorded.'}
                  {evidence.data?.map((e, index) => (
                    <div key={e.messageId ?? e.createdAt + index} className="grid gap-1">
                      {e.sessionId ? (
                        <button
                          type="button"
                          onClick={() => e.sessionId && chat(e.sessionId)}
                          className="flex items-center gap-1 hover:underline"
                        >
                          Open conversation <ArrowUpRight size={13} />
                        </button>
                      ) : e.origin === 'owner' ? (
                        'You'
                      ) : (
                        'Source unavailable'
                      )}
                      <Stamp version={e.version} date={e.createdAt} />
                    </div>
                  ))}
                </Section>
                <Section title="Version history" icon={History} count={history.data?.length}>
                  {history.isError
                    ? 'Could not load versions.'
                    : history.isPending
                      ? 'Loading…'
                      : !history.data.length && 'No versions recorded.'}
                  {history.data?.map((v) => (
                    <article key={v.version} className="grid min-w-0 gap-1">
                      <Stamp version={v.version} date={v.updatedAt} />
                      <p className="whitespace-pre-wrap leading-relaxed">{v.content}</p>
                      {v.version < memory.version && !memory.validUntil && !memory.disputed && (
                        <Action
                          tone="outline"
                          disabled={busy}
                          onClick={() =>
                            void mutate(async () => {
                              await api.editMemory(id, key, v.content, memory.version, {
                                kind: v.kind,
                                aliases: v.aliases,
                                title: v.title,
                                importance: v.importance,
                              });
                              await history.refetch();
                            }, 'Memory restored as a new version.')
                          }
                        >
                          Restore v{v.version}
                        </Action>
                      )}
                    </article>
                  ))}
                </Section>
                <Section title="Recall history" icon={Sparkles} count={recalls.data?.length}>
                  {recalls.isError
                    ? 'Could not load recalls.'
                    : recalls.isPending
                      ? 'Loading…'
                      : !recalls.data.length && 'No recalls recorded.'}
                  {recalls.data?.map((r) => (
                    <button
                      type="button"
                      key={r.runId + r.version}
                      className="grid min-w-0 gap-1 text-left hover:underline"
                      onClick={() => chat(r.sessionId)}
                    >
                      <Stamp version={r.version} date={r.createdAt} />
                      <span>{r.reason}</span>
                      {r.path.map((e) => (
                        <span className="text-xs text-muted" key={e.id}>
                          {e.source.replaceAll('_', ' ')} → {e.relation.replaceAll('_', ' ')} →{' '}
                          {e.target.replaceAll('_', ' ')}
                        </span>
                      ))}
                    </button>
                  ))}
                </Section>
              </>
            )}
          </div>
        </div>
      </div>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title={`Forget ${memory.title || key}?`}
        phrase="forget"
        action="Forget memory"
        busy={busy}
        run={async () => {
          if (await act.forget(memory)) {
            setAsking(false);
            follow('');
          }
        }}
      >
        {forgetNote(memory)}
      </ConfirmDialog>
    </motion.aside>
  );
}
