'use client';

import type { MemoryEdge } from '@jian/contracts';
import {
  ArrowDownLeft,
  ArrowUpRight,
  Copy,
  Info,
  Link2,
  type LucideIcon,
  Merge,
  Pencil,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import { motion, useReducedMotion } from 'motion/react';
import { type ReactNode, useState } from 'react';
import { forgetNote, memoryActions } from '../../components/memories/memory-actions';
import { copy } from '../../components/sessions/artifacts/source';
import { useThemeChoice } from '../../components/shell/theme';
import { Markdown } from '../../components/ui/markdown';
import {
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

import { useAgent, useProjects } from '../../lib/query/agent';
import { useActions } from '../../lib/workspace';
import { MoreMenu } from '../plugins/plugin-page';
import { memoryColors } from './memory-colors';
import type { Editor } from './memory-editor';

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const when = (date: string) => dateTime.format(new Date(date));

function Section({
  icon: Icon,
  title,
  children,
}: {
  icon: LucideIcon;
  title: string;
  children: ReactNode;
}) {
  return (
    <section className="min-w-0">
      <div className="flex items-center gap-2.5 px-3 py-2.5 text-[13px] font-medium">
        <Icon size={15} className="text-muted" aria-hidden="true" />
        <span className="flex-1">{title}</span>
      </div>
      <div className="grid min-w-0 gap-3 px-3 pb-3 text-[13px]">{children}</div>
    </section>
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
  const { theme } = useThemeChoice();
  const colorsByKind = memoryColors(theme);
  const projects = useProjects();
  const actions = useActions();
  const { api, mutate, busy } = actions;
  const act = memoryActions(actions, id);
  const [asking, setAsking] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const key = memory.key;
  const links = edges.filter((e) => e.source === key || e.target === key);
  const still = useReducedMotion();
  const scroller = useScrollGutter();
  const kind = memory.kind ?? 'fact';
  const color = colorsByKind[kind];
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
        className="flex min-w-0 items-center gap-1 px-1.5 transition-colors hover:bg-glass-hover"
      >
        <button
          type="button"
          aria-label={`Open ${target}`}
          onClick={() => follow(target)}
          className="flex min-w-0 flex-1 items-center gap-3 py-2.5 pl-2 text-left"
        >
          <span
            className="size-2 shrink-0 rounded-full"
            style={{
              backgroundColor: other?.kind ? colorsByKind[other.kind] : 'var(--muted)',
            }}
          />
          <span className="grid min-w-0 gap-0.5">
            <span
              title={other?.title || target.replaceAll('_', ' ')}
              className="block min-w-0 truncate whitespace-nowrap text-[13px] font-medium leading-5"
            >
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
      <div className="relative flex shrink-0 items-center gap-1 border-b border-glass-edge px-3 py-2">
        <span className="flex min-w-0 flex-1 items-center gap-2 text-[13px] font-medium capitalize">
          <span className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: color }} />
          {kind}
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
        <div className="mx-[calc(-1*var(--scroll-gutter,0px))] grid min-w-0 gap-4 p-4">
          <div className="grid min-w-0 gap-2.5">
            <h2 className="text-balance text-lg font-semibold leading-snug tracking-tight">
              {memory.title || key.replaceAll('_', ' ')}
            </h2>
            {memory.disputed && <p className="text-xs text-warn">Pending review</p>}
            <div className="markdown min-w-0 text-[14px] leading-relaxed wrap-anywhere">
              <Markdown text={memory.content} />
            </div>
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
              <div className="min-w-0 divide-y divide-glass-edge overflow-hidden rounded-lg border border-glass-edge bg-glass-hover">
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
                      className="flex w-full items-center justify-center gap-2 py-2 text-xs text-muted transition-colors hover:bg-glass-hover hover:text-ink"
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
          <div className="grid min-w-0 divide-y divide-glass-edge overflow-hidden rounded-lg border border-glass-edge bg-glass-hover">
            <Section title="Details" icon={Info}>
              <dl aria-label="Details" className="grid gap-2 text-xs">
                {memory.sharedFrom && (
                  <div className="flex justify-between gap-3">
                    <dt className="text-muted shrink-0">Shared by</dt>
                    <dd className="truncate">{memory.sharedFrom.name}</dd>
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
