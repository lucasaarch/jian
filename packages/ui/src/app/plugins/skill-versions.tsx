'use client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Action, surfaceCard } from '../../kit';
import type { LibrarySkill } from '../../lib/api';
import { keys } from '../../lib/query/keys';
import { useActions } from '../../lib/workspace';

export function SkillVersions({ profileId, skill }: { profileId: string; skill: LibrarySkill }) {
  const { api, mutate, busy } = useActions();
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const versions = useQuery({
    queryKey: ['profile', profileId, 'skill-versions', skill.name, skill.version],
    queryFn: () => api.skillVersions(profileId, skill.name),
    enabled: open,
  });
  return (
    <details
      className={`${surfaceCard} p-4 text-sm`}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="cursor-pointer font-medium">Version history · v{skill.version}</summary>
      <div className="mt-3">
        <Action
          tone="outline"
          disabled={busy}
          onClick={() =>
            void mutate(
              async () => {
                await api.archiveSkill(profileId, skill.name, {
                  archive: !skill.archived,
                  expectedVersion: skill.version,
                });
                await client.invalidateQueries({ queryKey: keys.skills(profileId) });
              },
              skill.archived ? 'Skill restored.' : 'Skill archived.',
            )
          }
        >
          {skill.archived ? 'Restore archived skill' : 'Archive skill'}
        </Action>
      </div>
      {versions.isLoading && <p>Loading versions…</p>}
      {versions.error && <p role="alert">Could not load versions.</p>}
      {versions.data?.map((v) => (
        <details key={v.version} className="mt-3 border-t border-glass-edge pt-3">
          <summary className="cursor-pointer text-muted">
            v{v.version} · {new Date(v.createdAt).toLocaleString()} · {v.applied} applied ·{' '}
            {v.validated} validated
          </summary>
          <div className="mt-3 grid gap-3">
            <p>{v.description}</p>
            <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words text-xs">
              {v.instructions}
            </pre>
            {v.version !== skill.version && (
              <Action
                tone="outline"
                disabled={busy}
                onClick={() =>
                  void mutate(async () => {
                    await api.restoreSkill(profileId, skill.name, v.version, skill.version);
                    await client.invalidateQueries({ queryKey: keys.skills(profileId) });
                  }, 'Version restored.')
                }
              >
                Restore v{v.version}
              </Action>
            )}
          </div>
        </details>
      ))}
    </details>
  );
}
