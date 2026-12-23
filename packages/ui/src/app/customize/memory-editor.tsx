'use client';
import { type MemoryInput, memoryKindSchema, relationSchema } from '@jian/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Action, Overlay, OverlayActions, SelectField, TextArea, TextField } from '../../kit';
import type { Memory } from '../../lib/api';
import { useAgent } from '../../lib/query/agent';
import { keys } from '../../lib/query/keys';
import { useActions } from '../../lib/workspace';

export const labels = (values: readonly string[]) =>
  values.map((value) => ({
    value,
    label: value.charAt(0).toUpperCase() + value.slice(1).replaceAll('_', ' '),
  }));
export const kinds = labels(memoryKindSchema.options);
export type Editor = { mode: 'create' } | { mode: 'edit' | 'connect' | 'merge'; memory: Memory };

export function MemoryEditor({
  editor,
  close,
  select,
}: {
  editor: Editor;
  close: () => void;
  select: (key: string) => void;
}) {
  const { id } = useAgent();
  const client = useQueryClient();
  const { api, busy } = useActions();
  const memory = editor.mode === 'create' ? undefined : editor.memory;
  const linking = editor.mode === 'connect' || editor.mode === 'merge';
  const [title, setTitle] = useState(memory?.title ?? memory?.key ?? '');
  const [kind, setKind] = useState(memory?.kind ?? 'fact');
  const [aliases, setAliases] = useState(memory?.aliases?.join(', ') ?? '');
  const [content, setContent] = useState(memory?.content ?? '');
  const [query, setQuery] = useState('');
  const [target, setTarget] = useState('');
  const [relation, setRelation] = useState('related_to');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const candidates = useQuery({
    queryKey: [...keys.memories(id), 'targets', query],
    queryFn: () => api.searchMemories(id, { q: query }),
    enabled: linking,
  });
  const options = candidates.data?.nodes.filter((n) => n.key !== memory?.key) ?? [];
  const other = options.find((n) => n.key === target);
  const submit = async () => {
    if (saving || busy) return;
    setSaving(true);
    try {
      const trimmed = content.trim();
      const fields = {
        title: title.trim(),
        kind,
        aliases: aliases
          .split(',')
          .map((a) => a.trim())
          .filter(Boolean),
      };
      const input: MemoryInput = {
        ...fields,
        key:
          memory?.key ??
          (title
            .toLowerCase()
            .normalize('NFKD')
            .replace(/[\u0300-\u036f]/g, '')
            .replace(/[^a-z0-9]+/g, '-')
            .slice(0, 85)
            .replace(/^-|-$/g, '') || 'memory') +
            '-' +
            crypto.randomUUID().slice(0, 8),
        content: trimmed,
        expectedVersion: memory?.version ?? 0,
      };
      if (editor.mode === 'connect') {
        await api.createMemoryEdge(id, {
          source: editor.memory.key,
          target,
          relation: relationSchema.parse(relation),
        });
      } else if (editor.mode === 'merge') {
        if (!other) return;
        await api.mergeMemories(id, {
          source: other.key,
          target: editor.memory.key,
          sourceVersion: other.version,
          targetVersion: editor.memory.version,
          content: trimmed,
        });
      } else if (memory) {
        if (
          fields.title === (memory.title ?? memory.key) &&
          kind === (memory.kind ?? 'fact') &&
          aliases === (memory.aliases ?? []).join(', ')
        )
          await api.editMemory(id, memory.key, trimmed, memory.version);
        else await api.editMemory(id, memory.key, trimmed, memory.version, fields);
      } else {
        const saved = await api.createMemory(id, input);
        select(saved.key);
      }
      await client.invalidateQueries({ queryKey: keys.memories(id) });
      close();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save this memory.');
    } finally {
      setSaving(false);
    }
  };
  const heading = {
    create: 'Add memory',
    edit: 'Edit memory',
    merge: 'Merge memories',
    connect: 'Connect memories',
  }[editor.mode];
  return (
    <Overlay
      open
      title={heading}
      size="form"
      dismissible={!saving}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <form
        className="grid gap-4 overlay-body"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        {linking ? (
          <>
            <p className="text-sm">{title}</p>
            {editor.mode === 'connect' && (
              <SelectField
                label="Relationship"
                value={relation}
                options={labels(relationSchema.options)}
                onValueChange={setRelation}
              />
            )}
            <TextField
              label="Search memories"
              value={query}
              maxLength={200}
              onChange={(e) => {
                setQuery(e.target.value);
                setTarget('');
              }}
            />
            <SelectField
              label={editor.mode === 'merge' ? 'Merge into this memory' : 'Target'}
              value={target}
              options={options.map((n) => ({
                label: n.title || n.key,
                value: n.key,
                detail: n.content.slice(0, 80),
              }))}
              onValueChange={(key) => {
                setTarget(key);
                if (editor.mode === 'merge')
                  setContent(
                    [memory?.content, options.find((n) => n.key === key)?.content].join('\n'),
                  );
              }}
            />
            {editor.mode === 'merge' && (
              <p className="text-sm text-muted">
                The selected entry will be removed. Its sources, links and projects will move to{' '}
                {title}. Review the combined text before saving.
              </p>
            )}
          </>
        ) : (
          <>
            <TextField
              label="Title"
              required
              maxLength={160}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
            <SelectField
              label="Type"
              value={kind}
              options={kinds}
              onValueChange={(v) => setKind(memoryKindSchema.parse(v))}
            />
            <TextField
              label="Aliases"
              placeholder="Separate names with commas"
              value={aliases}
              onChange={(e) => setAliases(e.target.value)}
            />
          </>
        )}
        {editor.mode !== 'connect' && (
          <TextArea
            label="Memory"
            rows={7}
            required
            value={content}
            maxLength={4000}
            onChange={(e) => setContent(e.target.value)}
          />
        )}
        {error && (
          <p role="alert" className="text-sm text-bad">
            {error}
          </p>
        )}
        <OverlayActions>
          <Action tone="quiet" disabled={saving} onClick={close}>
            Cancel
          </Action>
          <Action
            type="submit"
            tone="primary"
            busy={saving}
            disabled={
              busy ||
              !title.trim() ||
              !content.trim() ||
              content.length > 4000 ||
              (linking && !other)
            }
          >
            {editor.mode === 'merge' ? 'Merge' : 'Save'}
          </Action>
        </OverlayActions>
      </form>
    </Overlay>
  );
}
