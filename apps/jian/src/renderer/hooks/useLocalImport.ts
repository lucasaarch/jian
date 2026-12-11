import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import type { LocalImportSource } from '../api/local-imports';
import { applyLocalImportMutation, localImportPreviewQuery } from '../queries/local-imports';

const MAX_SELECTION = 200;

export type ImportOutcome = 'imported' | 'skipped';

export function useLocalImport() {
  const [source, setSource] = useState<LocalImportSource>('codex');
  const [selection, setSelection] = useState<string[]>([]);
  const [outcomes, setOutcomes] = useState<Map<string, ImportOutcome>>(() => new Map());
  const preview = useQuery(localImportPreviewQuery(source));
  const apply = useMutation(applyLocalImportMutation());

  function changeSource(next: LocalImportSource) {
    if (next === source || apply.isPending) return;
    apply.reset();
    setSelection([]);
    setOutcomes(new Map());
    setSource(next);
  }

  function refresh() {
    if (apply.isPending) return;
    apply.reset();
    setSelection([]);
    setOutcomes(new Map());
    void preview.refetch();
  }

  function toggle(id: string, checked: boolean) {
    setSelection((current) => {
      if (!checked) return current.filter((selected) => selected !== id);
      if (current.length >= MAX_SELECTION || current.includes(id)) return current;
      return [...current, id];
    });
  }

  function importSelection() {
    if (apply.isPending || !preview.isSuccess || preview.isFetching) return;
    const available = new Set(
      preview.data.filter(({ id, issue }) => !issue && !outcomes.has(id)).map(({ id }) => id),
    );
    const ids = selection.filter((id) => available.has(id));
    if (ids.length === 0) return;

    apply.mutate(
      { source, ids },
      {
        onSuccess(result) {
          setSelection([]);
          setOutcomes((current) => {
            const next = new Map(current);
            for (const id of result.imported) next.set(id, 'imported');
            for (const id of result.skipped) next.set(id, 'skipped');
            return next;
          });
        },
      },
    );
  }

  return {
    source,
    changeSource,
    preview,
    refresh,
    selection,
    outcomes,
    toggle,
    limitReached: selection.length >= MAX_SELECTION,
    apply,
    importSelection,
  };
}
