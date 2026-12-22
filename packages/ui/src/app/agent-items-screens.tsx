'use client';

import { useQueryClient } from '@tanstack/react-query';
import { Suspense, useRef, useState } from 'react';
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
import { keys } from '../lib/query/keys';
import { useNoInspector } from '../lib/stores/screen';
import { useUsage } from '../lib/usage';
import { useRouter, useSearchParams } from '../platform/navigation';
import { MemoriesPage, MemoriesWaiting } from './customize/memories-page';
import { SkillAddMenu, SkillOverlays, usePluginSkills } from './plugins/plugin-skills';
import { SkillsTab } from './plugins/skills-tab';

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
          description="Built-in skills and the library shared by your agents."
        />
        <PageToolbar>
          <SearchField
            label="Search skills"
            className="min-w-44 flex-1"
            value={query}
            onValueChange={setQuery}
          />
          <SkillAddMenu
            full={skills.full}
            create={skills.create}
            startImport={skills.startImport}
          />
        </PageToolbar>
        {skills.error && (
          <div className={`${surfaceCard} grid justify-items-start gap-3 p-4`} role="alert">
            <p className="text-sm text-muted">{skills.error}</p>
            <Action
              onClick={() => {
                void client.invalidateQueries({ queryKey: keys.skills });
                void client.invalidateQueries({ queryKey: keys.builtinSkills });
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
