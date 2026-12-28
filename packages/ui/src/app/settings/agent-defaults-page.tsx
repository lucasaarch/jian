'use client';

import type { AgentDefaultsPatch, AgentOverrides } from '@jian/contracts';
import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { RotateCcw } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { toast } from 'sonner';
import { type Role, roles, usableProviders } from '../../components/providers/catalog';
import type { RoleValue } from '../../components/providers/role-choices';
import { initial, toSelection } from '../../components/providers/use-model-defaults';
import { Action, iconButton, PageBody, PageHeading, surfaceCard } from '../../kit';
import { useAgentOverrides, useModelCatalog } from '../../lib/query/agent';
import { keys } from '../../lib/query/keys';
import { useNoInspector } from '../../lib/stores/screen';
import { useActions } from '../../lib/workspace';
import { DefaultField, fields } from './capabilities-page';
import { LiveDefaultsField, SearchDefaultsField } from './tool-defaults';

type Field = keyof AgentOverrides;
const labels = { search: 'Web search provider', live: 'Live call account' };

export function AgentDefaultsPage({ profileId }: { profileId: string }) {
  useNoInspector();
  const { api } = useActions();
  const client = useQueryClient();
  const saved = useAgentOverrides(profileId);
  const catalog = useModelCatalog();
  const configured = usableProviders(catalog);
  const { data: search } = useSuspenseQuery({
    queryKey: ['defaults', 'search'],
    queryFn: () => api.webSearch(),
    staleTime: 0,
  });
  const { data: live } = useSuspenseQuery({
    queryKey: ['defaults', 'live'],
    queryFn: () => api.liveCallDefaults(),
    staleTime: 0,
  });
  const [draft, setDraft] = useState<AgentDefaultsPatch>({ values: {}, inherit: [] });
  const overrides: AgentOverrides = { ...saved, ...draft.values };
  for (const key of draft.inherit) delete overrides[key];
  const inherited: AgentOverrides = {
    conversation: catalog.modelDefaults.conversation,
    learning: catalog.modelDefaults.learning ?? null,
    image: catalog.modelDefaults.image,
    audio: catalog.modelDefaults.audio,
    speech: catalog.modelDefaults.speech,
    search: search.configured && !search.automatic ? search.provider : 'auto',
    live,
  };
  const save = useMutation({
    mutationFn: (patch: AgentDefaultsPatch) => api.patchAgentDefaults(profileId, patch),
    onSuccess(next) {
      client.setQueryData(keys.agentDefaults(profileId), next);
      setDraft({ values: {}, inherit: [] });
      toast.success('Agent defaults saved.');
    },
  });
  const busy = save.isPending;
  const dirty = draft.inherit.length > 0 || Object.keys(draft.values).length > 0;
  const update = <K extends Field>(key: K, value: AgentOverrides[K]) => {
    setDraft((current) => ({
      ...current,
      values: { ...current.values, [key]: value },
      inherit: current.inherit.filter((name) => name !== key),
    }));
  };
  const reset = (key: Field) =>
    setDraft((current) => {
      const values = { ...current.values };
      delete values[key];
      return {
        values,
        inherit: Object.hasOwn(saved, key) ? [...current.inherit, key] : current.inherit,
      };
    });
  const wrap = (key: Field, content: ReactNode) => {
    const label =
      key === 'search' || key === 'live'
        ? labels[key]
        : key === 'channel'
          ? fields.conversation[0]
          : fields[key][0];
    return Object.hasOwn(overrides, key) ? (
      <div className="relative min-w-0">
        {content}
        <button
          type="button"
          className={`${iconButton} absolute right-3 top-2.5`}
          title="Use gateway default"
          aria-label={`Use gateway default for ${label}`}
          disabled={busy}
          onClick={() => reset(key)}
        >
          <RotateCcw size={14} />
        </button>
      </div>
    ) : (
      <div className={`${surfaceCard} flex items-center justify-between gap-3 p-4`}>
        <div className="grid min-w-0 gap-1">
          <p className="text-sm font-semibold">{label}</p>
          <p className="text-xs text-muted">Uses gateway default</p>
        </div>
        <Action
          size="small"
          tone="outline"
          disabled={busy}
          aria-label={`Override ${label}`}
          onClick={() => update(key, inherited[key])}
        >
          Override
        </Action>
      </div>
    );
  };
  const values = Object.fromEntries(
    roles.map(({ key }) => [key, initial(overrides[key] ?? null)]),
  ) as Record<Role, RoleValue>;
  const change = (role: Role, patch: Partial<RoleValue>) => {
    const next = toSelection({ ...values[role], ...patch });
    if (role === 'conversation' || role === 'learning')
      update(role, next === 'disabled' ? null : next);
    else update(role, next);
  };
  const field = (role: Role) =>
    wrap(
      role,
      <DefaultField role={role} busy={busy} defaults={{ catalog, configured, values, change }} />,
    );
  return (
    <PageBody className="h-full" labelledBy="agent-defaults-title">
      <PageHeading
        title="Agent defaults"
        id="agent-defaults-title"
        actions={
          <Action
            tone="primary"
            size="field"
            disabled={!dirty || busy}
            onClick={() => save.mutate(draft)}
          >
            {busy ? 'Saving…' : 'Save defaults'}
          </Action>
        }
      />
      {save.isError && (
        <p role="alert" className="text-sm text-bad">
          {save.error.message}
        </p>
      )}
      <div className="grid grid-cols-1 gap-4">
        {field('conversation')}
        {field('learning')}
        <section aria-label="AI tools" className="grid grid-cols-1 gap-4">
          <h2 className="text-xs font-medium text-muted">AI tools</h2>
          {wrap(
            'search',
            <SearchDefaultsField
              status={search}
              value={overrides.search && overrides.search !== 'auto' ? overrides.search : ''}
              busy={busy}
              save={(next) => update('search', next)}
            />,
          )}
          {field('image')}
          {field('audio')}
          {field('speech')}
          {wrap(
            'live',
            <LiveDefaultsField
              providers={configured}
              status={overrides.live}
              busy={busy}
              save={(next) => update('live', next)}
            />,
          )}
        </section>
      </div>
    </PageBody>
  );
}
