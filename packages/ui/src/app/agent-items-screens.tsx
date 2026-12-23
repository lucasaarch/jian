'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Suspense, useMemo, useRef, useState } from 'react';
import { History } from '../components/sessions/history';
import { filterSkills } from '../components/skills/skill-items';
import {
  Action,
  PageBody,
  PageHeading,
  PageToolbar,
  SearchField,
  SettingsGroup,
  SettingsRowsSkeleton,
  SkeletonRegion,
  surfaceCard,
} from '../kit';
import { agentItemsPath, agentSkillPath } from '../lib/navigation';
import { useAgent } from '../lib/query/agent';
import { keys } from '../lib/query/keys';
import { useNoInspector } from '../lib/stores/screen';
import { useUsage } from '../lib/usage';
import { useActions } from '../lib/workspace';
import { useRouter, useSearchParams } from '../platform/navigation';
import { MemoriesPage, MemoriesWaiting } from './customize/memories-page';
import { useLearningRows } from './learning-rows';
import { SkillAddMenu, SkillOverlays, usePluginSkills } from './plugins/plugin-skills';
import { SkillsTab } from './plugins/skills-tab';

export function AgentLearningScreen() {
  useNoInspector();
  const agent = useAgent();
  const { api } = useActions();
  const thread = useQuery({
    queryKey: keys.learningThread(agent.id),
    queryFn: () => api.learningThread(agent.id),
    staleTime: 0,
  });
  const reader = useMemo(
    () => ({
      messages: api.messages,
      activities: api.activities,
      timeline: api.timeline,
      run: api.run,
      toolStep: api.toolStep,
    }),
    [api],
  );
  const sessionId = thread.data?.sessionId;
  const reviewRow = useLearningRows(agent.id, sessionId);
  return (
    <section className="conversation-pane h-full" aria-label="Learning">
      {sessionId ? (
        <div className="conversation-chat">
          <History
            key={sessionId}
            reviewRow={reviewRow}
            api={reader}
            profileId={agent.id}
            sessionId={sessionId}
            agent={agent}
            empty="Waiting for the first review."
          />
        </div>
      ) : (
        <div className="grid flex-1 place-content-center justify-items-center gap-3 px-6 text-center text-sm text-muted">
          {thread.isError ? (
            <>
              <p role="alert">Could not load learning history.</p>
              <Action size="field" onClick={() => void thread.refetch()}>
                Retry
              </Action>
            </>
          ) : (
            <p role="status">
              {thread.isPending
                ? 'Loading learning history…'
                : 'Automatic reviews will appear here after the first one runs.'}
            </p>
          )}
        </div>
      )}
    </section>
  );
}

export function AgentMemoriesScreen({ profileId }: { profileId: string }) {
  useNoInspector();
  useUsage('memories');
  const router = useRouter();
  const params = useSearchParams();
  const open = params.get('memory') ?? '';
  const mode = params.get('view') === 'review' ? 'review' : 'graph';
  const requested = params.get('date') ?? '';
  const date = /^\d{4}-\d{2}-\d{2}$/.test(requested) ? requested : '';
  const url = (key: string, view = mode, day = date) => {
    const query = new URLSearchParams();
    if (key) query.set('memory', key);
    if (view !== 'graph') query.set('view', view);
    if (day) query.set('date', day);
    return path + (query.size ? `?${query.toString()}` : '');
  };
  const entered = useRef(false);
  const path = agentItemsPath(profileId, 'memories');
  const select = (key: string) => {
    if (!key) {
      if (entered.current) router.back();
      else router.replace(url(''));
      entered.current = false;
    } else {
      const href = url(key);
      if (open) router.replace(href);
      else {
        entered.current = true;
        router.push(href);
      }
    }
  };

  return (
    <div className="flex h-full min-h-0">
      <section aria-label="Memories" className="flex min-h-0 min-w-0 flex-1">
        <Suspense fallback={<MemoriesWaiting />}>
          <MemoriesPage
            selection={{
              open,
              select,
              mode,
              date,
              change: (view, day) => {
                entered.current = false;
                router.replace(url('', view, day));
              },
            }}
          />
        </Suspense>
      </section>
    </div>
  );
}

export function AgentSkillsScreen() {
  const { id } = useAgent();
  useNoInspector();
  const client = useQueryClient();
  const skills = usePluginSkills(agentSkillPath);
  const [query, setQuery] = useState('');
  const found = filterSkills(skills.items, query);

  return (
    <div className="flex h-full min-h-0">
      <PageBody labelledBy="agent-skills-title">
        <PageHeading
          id="agent-skills-title"
          title="Skills"
          description="Manage the skills this agent can use, import or learn."
        />
        <PageToolbar>
          <SearchField
            label="Search skills"
            className="min-w-44 flex-1"
            value={query}
            onValueChange={setQuery}
          />
          <SkillAddMenu create={skills.create} startImport={skills.startImport} />
        </PageToolbar>
        {skills.error && (
          <div className={`${surfaceCard} grid justify-items-start gap-3 p-4`} role="alert">
            <p className="text-sm text-muted">{skills.error}</p>
            <Action
              onClick={() => {
                void client.invalidateQueries({ queryKey: keys.skills(id) });
                void client.invalidateQueries({ queryKey: keys.builtinSkills(id) });
              }}
            >
              Try again
            </Action>
          </div>
        )}
        {skills.loading ? (
          <SkeletonRegion label="Loading skills…">
            <SettingsGroup>
              <SettingsRowsSkeleton count={4} />
            </SettingsGroup>
          </SkeletonRegion>
        ) : found.length ? (
          <SkillsTab items={found} onOpen={skills.show} />
        ) : skills.error ? null : (
          <p className={`${surfaceCard} px-4 py-3 text-[13px] text-muted`}>
            {query.trim() ? 'No skill matches.' : 'No skills yet.'}
          </p>
        )}
        <SkillOverlays {...skills.overlays} />
      </PageBody>
    </div>
  );
}
