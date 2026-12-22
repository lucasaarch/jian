'use client';

import type { MemoryEdge } from '@jian/contracts';
import { useQuery } from '@tanstack/react-query';
import { Copy, Merge, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import { forgetNote, memoryActions } from '../../components/memories/memory-actions';
import { copy } from '../../components/sessions/artifacts/source';
import {
  Action,
  BackLink,
  ConfirmDialog,
  iconButton,
  MenuDivider,
  MenuEntry,
  MultiSelectField,
} from '../../kit';
import type { Memory } from '../../lib/api';

import { agentPath } from '../../lib/navigation';
import { useAgent, useProjects } from '../../lib/query/agent';
import { keys } from '../../lib/query/keys';
import { useActions } from '../../lib/workspace';
import { useRouter } from '../../platform/navigation';
import { MoreMenu } from '../plugins/plugin-page';
import type { Editor } from './memory-editor';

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
  const key = memory.key;
  const prefix = [...keys.memories(id), key];
  const history = useQuery({
    queryKey: [...prefix, 'history'],
    queryFn: () => api.memoryHistory(id, key),
    enabled: !!api.memoryHistory,
  });
  const evidence = useQuery({
    queryKey: [...prefix, 'evidence'],
    queryFn: () => api.memoryEvidence(id, key),
    enabled: !!api.memoryEvidence,
  });
  const recalls = useQuery({
    queryKey: [...prefix, 'recalls'],
    queryFn: () => api.memoryRecalls(id, key),
    enabled: !!api.memoryRecalls,
  });
  const links = edges.filter((e) => e.source === key || e.target === key);
  const chat = (session: string) => router.push(agentPath(id, `sessions/${session}`));
  const open = (target: string) => (
    <button
      type="button"
      className="min-w-0 text-left hover:underline"
      aria-label={`Open ${target}`}
      onClick={() => follow(target)}
    >
      {nodes.find((n) => n.key === target)?.title || target.replaceAll('_', ' ')}
    </button>
  );
  return (
    <aside className="grid min-w-0 content-start gap-4 p-1 text-sm [overflow-wrap:anywhere]">
      <div className="flex items-center justify-between">
        <BackLink onClick={() => follow('')}>Overview</BackLink>
        {!historical && (
          <div className="flex items-center gap-1">
            <Action size="small" tone="outline" onClick={() => edit({ mode: 'edit', memory })}>
              Edit
            </Action>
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
          </div>
        )}
      </div>
      <div>
        <h2 className="text-lg font-semibold">{memory.title || key}</h2>
        <p className="text-xs text-muted">
          {memory.kind} · v{memory.version}
        </p>
      </div>
      {memory.disputed && <p className="text-warn">Pending review</p>}
      <p className="whitespace-pre-wrap leading-relaxed">{memory.content}</p>
      <details>
        <summary className="cursor-pointer font-medium">Details</summary>
        <dl aria-label="Details" className="grid gap-1 text-xs text-muted">
          <div>
            v{memory.version} · Updated {new Date(memory.updatedAt).toLocaleString()}
          </div>
          {memory.createdAt && <div>Created {new Date(memory.createdAt).toLocaleDateString()}</div>}
          {memory.validFrom && <div>Valid from {new Date(memory.validFrom).toLocaleString()}</div>}
          {memory.validUntil && (
            <div>Valid until {new Date(memory.validUntil).toLocaleString()}</div>
          )}

          {!!memory.aliases?.length && <div>Also known as {memory.aliases.join(', ')}</div>}
        </dl>
      </details>
      <section className="grid min-w-0 gap-2 border-t border-line pt-3">
        <h3 className="font-medium">Connections</h3>
        {links.map((e) => {
          const target = e.source === key ? e.target : e.source;
          return (
            <div key={e.id} className="flex min-w-0 items-center gap-2">
              <span className="shrink-0 text-xs text-muted">
                {e.source === key ? '→' : '←'} {e.relation.replaceAll('_', ' ')}
              </span>
              {open(target)}
              {!historical && (
                <button
                  type="button"
                  aria-label={`Unlink ${target}`}
                  className={`${iconButton} ml-auto`}
                  onClick={() =>
                    void mutate(() => api.deleteMemoryEdge(id, e.id), 'Connection removed.')
                  }
                >
                  <X size={14} />
                </button>
              )}
            </div>
          );
        })}
        {(memory.links ?? [])
          .filter((k) => !links.some((e) => e.target === k || e.source === k))
          .map((k) => (
            <div key={k} className="flex items-center justify-between">
              {open(k)}
              {!historical && (
                <button
                  type="button"
                  aria-label={`Unlink ${k}`}
                  className={iconButton}
                  onClick={() => void act.unlink(memory, k)}
                >
                  <X size={14} />
                </button>
              )}
            </div>
          ))}
        {!historical && (
          <Action size="small" onClick={() => edit({ mode: 'connect', memory })}>
            Add connection
          </Action>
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
      {!historical && (
        <>
          <details>
            <summary className="cursor-pointer font-medium">Sources</summary>
            {evidence.data?.length === 0 && (
              <p className="mt-2 text-xs text-muted">Source unavailable</p>
            )}
            {evidence.data?.map((e, index) => (
              <div key={e.messageId ?? e.createdAt + index} className="mt-2 text-xs text-muted">
                {e.sessionId ? (
                  <button
                    type="button"
                    onClick={() => chat(e.sessionId as string)}
                    className="text-ink hover:underline"
                  >
                    Open conversation ↗
                  </button>
                ) : e.origin === 'owner' ? (
                  'You'
                ) : (
                  'Source unavailable'
                )}{' '}
                · v{e.version} · {new Date(e.createdAt).toLocaleDateString()}
              </div>
            ))}
          </details>
          <details>
            <summary className="cursor-pointer font-medium">Version history</summary>
            {history.data?.map((v) => (
              <article key={v.version} className="mt-3">
                <small className="text-muted">
                  v{v.version} · {new Date(v.updatedAt).toLocaleString()}
                </small>
                <p>{v.content}</p>
              </article>
            ))}
          </details>
          <details>
            <summary className="cursor-pointer font-medium">Recall history</summary>
            {recalls.data?.map((r) => (
              <button
                type="button"
                key={r.runId + r.version}
                className="mt-3 block text-left hover:underline"
                onClick={() => chat(r.sessionId)}
              >
                {r.reason} · v{r.version}
                <span className="block text-xs text-muted">
                  {new Date(r.createdAt).toLocaleString()}
                </span>
                {r.path.map((e) => (
                  <span className="block text-xs" key={e.id}>
                    {e.source} → {e.relation.replaceAll('_', ' ')} → {e.target}
                  </span>
                ))}
              </button>
            ))}
            {!recalls.data?.length && <p className="mt-2 text-muted">No recalls recorded.</p>}
          </details>
        </>
      )}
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
    </aside>
  );
}
