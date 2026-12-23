'use client';

import { useRef, useState } from 'react';
import { toast } from 'sonner';
import type {
  GatewayApi,
  ModelDefaultsInput,
  ModelSelection,
  ReasoningEffort,
} from '../../lib/api';
import { useAutosave } from '../../lib/autosave';
import { useModelCatalog } from '../../lib/query/agent';
import { useRefresh } from '../../lib/workspace';
import { type Role, roles, usableProviders } from './catalog';
import { type RoleValue, withDefaultEffort } from './role-choices';

const empty: RoleValue = {
  providerId: '',
  modelId: '',
  reasoningEffort: '',
  disabled: false,
};

export function initial(
  selection: ModelSelection | 'disabled' | null,
  paused?: ModelSelection,
): RoleValue {
  if (selection === 'disabled')
    return paused ? { ...initial(paused), disabled: true } : { ...empty, disabled: true };
  if (!selection) return empty;

  return {
    providerId: selection.providerId,
    modelId: selection.modelId,
    reasoningEffort: selection.reasoningEffort ?? '',
    voiceName: selection.voiceName,
    language: selection.language,
    disabled: false,
  };
}

export function toSelection(value: RoleValue): ModelSelection | 'disabled' | null {
  if (value.disabled) return 'disabled';
  if (!value.providerId || !value.modelId.trim()) return null;

  return {
    providerId: value.providerId,
    modelId: value.modelId.trim(),
    ...(value.reasoningEffort ? { reasoningEffort: value.reasoningEffort as ReasoningEffort } : {}),
    ...(value.language ? { language: value.language } : {}),
    ...(value.voiceName ? { voiceName: value.voiceName } : {}),
  };
}

/**
 * A switch of gateway unmounts this form. Its queued writes keep their own API and only
 * replace edited roles, so a fallback shown in another row never becomes a fixed choice.
 */
export function useModelDefaults(api: GatewayApi) {
  const catalog = useModelCatalog();
  const configured = usableProviders(catalog);
  const [values, setValues] = useState<Record<Role, RoleValue>>(() => {
    return Object.fromEntries(
      roles.map((role) => {
        const saved = catalog.modelDefaults[role.key];
        const selection = saved ?? null;
        const resolved =
          selection && selection !== 'disabled' && role.tools
            ? withDefaultEffort(selection, catalog)
            : selection;
        const paused =
          role.key === 'image' || role.key === 'audio' || role.key === 'speech'
            ? catalog.modelDefaults.paused?.[role.key]
            : undefined;
        return [role.key, initial(resolved ?? null, paused)];
      }),
    ) as Record<Role, RoleValue>;
  });

  const refresh = useRefresh();
  const latest = useRef(values);
  const changed = useRef(new Set<Role>());
  const current = useRef(catalog.modelDefaults);
  if (catalog.modelDefaults.updatedAt > current.current.updatedAt)
    current.current = catalog.modelDefaults;

  const { schedule, flush } = useAutosave(async () => {
    const pending = new Set(changed.current);
    const snapshot = latest.current;
    if (!pending.size) return;
    try {
      const values = Object.fromEntries(
        roles.map((role) => [
          role.key,
          pending.has(role.key)
            ? toSelection(snapshot[role.key])
            : (current.current[role.key] ?? null),
        ]),
      );
      const conversation = pending.has('conversation')
        ? toSelection(snapshot.conversation)
        : (current.current.conversation ?? null);
      const saved = await api.setModelDefaults({
        ...values,
        channel: conversation,
      } as ModelDefaultsInput);
      if (saved) current.current = saved;
      for (const role of pending)
        if (snapshot[role] === latest.current[role]) changed.current.delete(role);
      toast.success('Defaults saved.', { id: 'model-defaults-autosave' });
      void refresh();
    } catch (error) {
      // Only undo the values rejected by this request. Newer edits still have a save queued.
      const restored = { ...latest.current };
      for (const role of pending) {
        if (snapshot[role] !== latest.current[role]) continue;
        restored[role] = initial(current.current[role] ?? null);
        changed.current.delete(role);
      }
      latest.current = restored;
      setValues(restored);
      toast.error(error instanceof Error ? error.message : 'That could not be saved.', {
        id: 'model-defaults-autosave',
      });
    }
  });

  const change = (role: Role, patch: Partial<RoleValue>) => {
    const next = { ...latest.current, [role]: { ...latest.current[role], ...patch } };

    changed.current.add(role);
    latest.current = next;
    setValues(next);
    schedule(0);
  };

  return { catalog, configured, values, change, flush };
}
