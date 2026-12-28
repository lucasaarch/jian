'use client';

import { effectiveModels, GATEWAY_SESSION_CHANNEL } from '@jian/contracts';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import type { GatewayApi, Session } from '../../lib/api';
import { useAgentOverrides, useModelCatalog } from '../../lib/query/agent';
import { countUsage } from '../../lib/usage';
import { usableProviders } from '../providers/catalog';
import { preferredModelSelection, withDefaultEffort } from '../providers/role-choices';
import { modelEntries } from './model-entries';
import { EffortMenu, type MenuAlign, ModelMenu } from './model-menu';

/**
 * The model one conversation runs on, over the profile's defaults, and its reasoning effort.
 * It applies from the next turn; one already under way keeps the model it started with.
 */
export function useSessionModel({
  api,
  profileId,
  session,
  draftModel,
  onDraftChange,
  className,
  saved,
  menuAlign,
  remembers = false,
}: {
  api: GatewayApi;
  profileId: string;
  session?: Session;
  draftModel?: Session['model'];
  onDraftChange?: (model: Session['model']) => void;
  className?: string;
  saved: () => void;
  /** Where the menus line up with their triggers; the end unless the controls sit on the left. */
  menuAlign?: MenuAlign;
  /** Count explicit composer choices separately from other uses of this menu. */
  remembers?: boolean;
}) {
  const [savedModel, setSavedModel] = useState(session?.model);
  const [busy, setBusy] = useState(false);
  const initialSave = useRef(false);

  const base = useModelCatalog();
  const catalog = {
    ...base,
    modelDefaults: effectiveModels(base.modelDefaults, useAgentOverrides(profileId)),
  };
  const providers = usableProviders(catalog);
  const fallback =
    catalog.modelDefaults.conversation ??
    preferredModelSelection('conversation', catalog, providers);
  const model = withDefaultEffort(
    session ? (savedModel ?? session.model ?? fallback) : (draftModel ?? fallback),
    catalog,
  );
  useEffect(() => {
    if (!session || session.channel !== GATEWAY_SESSION_CHANNEL || !model || initialSave.current) {
      return;
    }
    initialSave.current = true;
    if (JSON.stringify(session.model) === JSON.stringify(model)) return;

    setSavedModel(model);
    setBusy(true);
    void api
      .setSessionModel(profileId, session.id, model)
      .then(saved)
      .catch((error: unknown) => {
        toast.error(
          error instanceof Error ? error.message : 'The conversation model could not be saved.',
        );
      })
      .finally(() => setBusy(false));
  }, [api, model, profileId, saved, session]);

  useEffect(() => {
    if (!session && !draftModel && model) onDraftChange?.(model);
  }, [draftModel, model, onDraftChange, session]);

  const save = async (next: Session['model']) => {
    const previous = model;
    const selection = withDefaultEffort(next, catalog);

    if (session) setSavedModel(selection);
    else onDraftChange?.(selection);
    setBusy(true);

    try {
      if (session) await api.setSessionModel(profileId, session.id, selection ?? null);

      saved();
    } catch (error) {
      setSavedModel(previous);
      toast.error(error instanceof Error ? error.message : 'The model could not be changed.');
    } finally {
      setBusy(false);
    }
  };

  const entries = modelEntries('conversation', catalog, providers, model);

  const current = entries.find(
    (entry) => entry.providerId === model?.providerId && entry.modelId === model?.modelId,
  );
  const select = (next: Session['model'], kind: 'model' | 'effort') => {
    if (remembers) countUsage(kind === 'model' ? 'model_changed' : 'effort_changed');
    void save(next);
  };
  const buttons = (
    <div className={`session-model ${className ?? ''}`}>
      <ModelMenu
        label="Model for this conversation"
        models={entries}
        value={model}
        disabled={busy}
        align={menuAlign}
        onChange={(next) => select(next, 'model')}
      />
      <EffortMenu
        model={current}
        value={model}
        disabled={busy}
        align={menuAlign}
        onChange={(next) => select(next, 'effort')}
      />
    </div>
  );
  return { buttons, entries, current, value: model, busy, select };
}

export function SessionModel(props: Parameters<typeof useSessionModel>[0]) {
  return useSessionModel(props).buttons;
}
